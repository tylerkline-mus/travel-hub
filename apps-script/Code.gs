/**
 * Travel Hub — Google Apps Script backend
 * ---------------------------------------------------------------
 * Paste this whole file into Extensions → Apps Script on your
 * Travel Hub Google Sheet, run setup() once, then deploy as a
 * Web App (Execute as: Me, Who has access: Anyone).
 *
 * Script Properties (Project Settings → Script Properties):
 *   TOKEN       your passphrase (setup() creates one if missing)
 *   PLACES_KEY  your Google Maps Platform API key (optional but
 *               needed for place names, hours and addresses)
 */

const SHEETS = {
  Trips: ['id', 'name', 'destination', 'start', 'end', 'timezone', 'notes', 'created', 'updated'],
  Items: ['id', 'trip_id', 'kind', 'category', 'title', 'city', 'region', 'country', 'address',
          'lat', 'lng', 'place_id', 'maps_url', 'hours', 'website', 'day', 'start_time', 'end_time',
          'confirmation', 'status', 'source', 'notes', 'created', 'updated',
          'end_day', 'parent_id', 'seq', 'priority',
          'from_code', 'to_code', 'from_name', 'to_name', 'from_lat', 'from_lng', 'to_lat', 'to_lng', 'types',
          'summary',   // Google's one-line description ('-' = Google has none), fetched once by fillSummaries
          'blurb'],    // a one-line description Claude wrote (used when Google has none)
  Plan:  ['trip_id', 'day', 'item_id', 'order', 'note'],
  Log:   ['id', 'trip_id', 'item_id', 'place_id', 'title', 'lat', 'lng', 'logged_at', 'timezone',
          'origin', 'note', 'would_return', 'cost', 'currency', 'photo_url', 'created',
          'parent_id', 'day', 'seq', 'time', 'mode', 'address', 'city', 'maps_url', 'updated', 'rating', 'category',
          'here_lat', 'here_lng',    // where the phone actually was (so a wrong guess can be fixed from the app)
          'icon'],                   // a small line drawing Claude made from the stop's photo (JSON paths on a 48-unit square), drawn in the poster's key
  Routes: ['key', 'polyline', 'duration', 'distance', 'created'],
  // Photos, sounds and souvenirs kept with a logged stop. The files live in Drive (Travel Hub / <trip>), private to you.
  Artifacts: ['id', 'log_id', 'trip_id', 'kind', 'title', 'note', 'file_id', 'mime', 'duration', 'seq', 'created', 'updated',
              'day', 'lat', 'lng', 'look'],   // stamps belong to a day, not a stop; look 'photo' = show the photo, not just the ink
  // A chapter is a stretch of a trip (dates + places near where you stay then). It's a lens: items stay on the trip.
  Chapters: ['id', 'trip_id', 'name', 'start', 'end', 'radius_km', 'created', 'updated'],
  // Review links. token is the secret in the link; revoked = when it was turned off.
  Shares: ['id', 'token', 'trip_id', 'chapter_id', 'who', 'created', 'revoked'],
  // One answer per person per item: plan | nearby | pass | later
  Reactions: ['id', 'share_id', 'item_id', 'answer', 'created', 'updated'],
  // What someone with a review link sent in. Never written into Items until you keep it (asks are the exception: they become ideas).
  Inbox: ['id', 'share_id', 'trip_id', 'kind', 'text', 'title', 'note', 'category', 'city', 'address', 'lat', 'lng',
          'place_id', 'maps_url', 'website', 'image', 'types', 'hours', 'status', 'item_id', 'created', 'updated'],
  // Walks recorded with a GPS tracker (a .gpx file): the real path, simplified, as an encoded polyline.
  // start/end are ISO times; start_time/end_time the clock in the trip's timezone; moving_min leaves out the standing still.
  Tracks: ['id', 'trip_id', 'day', 'title', 'start', 'end', 'start_time', 'end_time', 'timezone',
           'distance_m', 'duration_min', 'moving_min', 'climb_m', 'points', 'polyline', 'note', 'created', 'updated',
           'kind',     // '' = a walk; cut out of a recording: 'train' | 'bus' | 'car', or 'ride' until you say which
           'stays'],   // pauses along the walk (4+ min within 50 m): JSON [[lat, lng, from, to], …], times in epoch seconds
  // Carousels made in the app: the dates they cover and, as JSON, the slides and every choice (photos are ids in Artifacts).
  Carousels: ['id', 'trip_id', 'title', 'start', 'end', 'data', 'created', 'updated'],
};

// What a review link (someone you shared a chapter with) may do. Nothing here edits or deletes your rows.
const REVIEW_ACTIONS = {
  review: function (p, sh) { return reviewPayload(sh); },
  react: function (p, sh) { return reviewReact(p, sh); },
  suggest: function (p, sh) { return reviewSuggest(p, sh); },
};

// What a phone key may do (a Shares row with chapter_id 'phone', used by the "Reel to Hub" and "Map to Hub" shortcuts): hand in a screenshot's words or a Google Maps place, nothing else.
const PHONE_ACTIONS = {
  drop: function (p, sh) { return phoneDrop(p, sh); },
  place: function (p, sh) { return phonePlace(p, sh); },
};

// What a Google lookup is allowed to fill in on an existing item
const LOCATION_FIELDS = ['city', 'region', 'country', 'address', 'lat', 'lng', 'place_id', 'maps_url', 'hours', 'website', 'types'];

// How each travel mode is asked of the Google Routes API
const ROUTE_MODES = { walk: 'WALK', transit: 'TRANSIT', train: 'TRANSIT', car: 'DRIVE', tour: 'DRIVE', bike: 'BICYCLE' };

const PLACE_FIELDS = ['id', 'displayName', 'formattedAddress', 'location', 'regularOpeningHours',
  'websiteUri', 'googleMapsUri', 'primaryTypeDisplayName', 'addressComponents', 'utcOffsetMinutes', 'types'];

/* ---------------------------------------------------------------
 * One-time setup: creates the tabs and headers, keeps every cell
 * as plain text so dates and IDs never get auto-converted.
 * ------------------------------------------------------------- */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const headers = SHEETS[name];
    const existing = sh.getLastColumn() > 0
      ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String)
      : [];
    // Add any missing headers to the right without disturbing existing ones
    const missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
    const finalHeaders = existing.filter(String).concat(missing);
    sh.getRange(1, 1, 1, finalHeaders.length).setValues([finalHeaders]).setFontWeight('bold');
    sh.getRange(1, 1, sh.getMaxRows(), finalHeaders.length).setNumberFormat('@');
    sh.setFrozenRows(1);
  });
  const def = ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0) ss.deleteSheet(def);

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN')) {
    const token = Utilities.getUuid().split('-')[0];
    props.setProperty('TOKEN', token);
    Logger.log('Created passphrase (TOKEN): ' + token);
  } else {
    Logger.log('Passphrase (TOKEN) already set: ' + props.getProperty('TOKEN'));
  }
  if (!props.getProperty('PLACES_KEY')) {
    Logger.log('No PLACES_KEY yet — Maps links will save, but without hours/address lookup.');
  }
}

/** Run this from the editor to check your Places key works. */
function testPlaces() {
  const r = resolveText('https://www.google.com/maps/place/Harpa/@64.1502,-21.9326,17z');
  Logger.log(JSON.stringify(r, null, 2));
}

/* ---------------------------------------------------------------
 * Web endpoints
 * ------------------------------------------------------------- */
function doGet(e) {
  return handle((e && e.parameter) || {});
}

function doPost(e) {
  let p = {};
  try { p = JSON.parse(e.postData.contents); } catch (err) { p = (e && e.parameter) || {}; }
  return handle(p);
}

function handle(p) {
  try {
    // A review link: its own key (reviewKey, never `share`, which the app uses to make links), and only the few things a review link may do
    if (p.reviewKey && !p.token) {
      const plain = p.format === 'text';   // a shortcut shows the answer as a notification
      const no = function (msg, gone) { return plain ? ContentService.createTextOutput(msg) : json(gone ? { ok: false, error: msg, gone: true } : { ok: false, error: msg }); };
      const sh = shareByToken(p.reviewKey);
      const phone = sh ? isPhoneKey(sh) : !!PHONE_ACTIONS[p.action];
      const rfn = (phone ? PHONE_ACTIONS : REVIEW_ACTIONS)[p.action];
      if (!rfn) return no(phone ? 'Not available from a phone key' : 'Not available from a review link');
      if (!sh) return no(phone ? 'That key isn’t right, or it has been turned off. Check it in Travel Hub, Settings.' : 'This link has been turned off', true);
      try {
        const out = rfn(p, sh);
        return plain ? ContentService.createTextOutput(String(out)) : json({ ok: true, data: out });
      } catch (err) { return no(String((err && err.message) || err)); }
    }
    const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
    if (!token || String(p.token) !== token) return json({ ok: false, error: 'Wrong passphrase', got: receivedSummary(p) });
    const fn = ACTIONS[p.action];
    if (!fn) return json({ ok: false, error: 'Unknown action: ' + p.action });
    // Shortcuts cut a link off at "https://" when it sits inside another address, so they send it
    // Base64-encoded as b64 instead. Unpack it into text.
    if (p.b64 && !p.text) p.text = fromBase64(p.b64);
    const data = fn(p);
    if (p.format === 'text') {
      if (data && typeof data === 'object') {
        const where = data.trip_id ? ((readTable('Trips').filter(function (t) { return t.id === data.trip_id; })[0] || {}).name || 'your trip') : 'Someday';
        return ContentService.createTextOutput((data._duplicate ? 'Already saved: ' : 'Saved ') + (data.title || 'it') + ' to ' + where);
      }
      return ContentService.createTextOutput(String(data));
    }
    return json({ ok: true, data: data });
  } catch (err) {
    return json({ ok: false, error: String((err && err.message) || err) });
  }
}

/** For troubleshooting shortcuts: which fields arrived and how long each was (never the values). */
function receivedSummary(p) {
  return Object.keys(p || {}).map(function (k) { return k + '(' + String(p[k]).length + ')'; }).join(' ') || 'nothing';
}

function fromBase64(b) {
  // '+' turns into a space in web addresses; URL-safe Base64 uses - and _
  const clean = String(b).trim().replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
  try { return Utilities.newBlob(Utilities.base64Decode(clean)).getDataAsString(); } catch (e) { return ''; }
}

/** Turns what a shortcut sends as `trip` into a trip id: 'auto', 'Someday', a trip id, or a trip's name. Unknown → Someday. */
function resolveTripParam(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.toLowerCase() === 'someday') return '';
  if (s.toLowerCase() === 'auto') return currentOrNextTripId();
  const trips = readTable('Trips');
  const t = trips.filter(function (x) { return x.id === s; })[0] ||
            trips.filter(function (x) { return String(x.name).trim().toLowerCase() === s.toLowerCase(); })[0];
  return t ? t.id : '';
}

/** The trip happening now (a day either side counts), otherwise the next one coming up. '' if none. */
function currentOrNextTripId() {
  const today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  const shift = function (d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return Utilities.formatDate(x, 'UTC', 'yyyy-MM-dd'); };
  const trips = readTable('Trips').filter(function (t) { return t.start; })
    .sort(function (a, b) { return a.start.localeCompare(b.start); });
  const now = trips.filter(function (t) { return shift(t.start, -1) <= today && today <= shift(t.end || t.start, 1); })[0];
  if (now) return now.id;
  const next = trips.filter(function (t) { return t.start > today; })[0];
  return next ? next.id : '';
}

/* What time is it where you are? On travel days the trip's timezone isn't yours yet (leaving Louisville for Tokyo), so the
   shortcuts go by the phone's: the app reports it each time it opens. */
function rememberPhoneTz(tz) {
  if (!tz) return;
  try {
    Utilities.formatDate(new Date(), String(tz), 'HH:mm');
    PropertiesService.getScriptProperties().setProperty('PHONE_TZ', tz + '|' + Date.now());
  } catch (e) {}
}
function phoneTz(maxHours) {
  const v = String(PropertiesService.getScriptProperties().getProperty('PHONE_TZ') || '').split('|');
  return v[0] && (!maxHours || Date.now() - (+v[1] || 0) < maxHours * 3600000) ? v[0] : '';
}
function tzOffsetHours(tz) {
  const z = Utilities.formatDate(new Date(), tz, 'Z');   // +0900
  return (z.charAt(0) === '-' ? -1 : 1) * (+z.slice(1, 3) + +z.slice(3, 5) / 60);
}
/** Which timezone a shortcut's tap belongs to. With a location: the trip's, unless that spot is hours of longitude away from it
    (then the phone's or the script's own, whichever fits). Without one: the last thing logged or the phone, if recent, else the trip's. */
function tapTz(trip, lng, logs) {
  const tz = trip.timezone || 'UTC';
  if (lng != null && lng !== '') {
    const fits = function (z) { const d = Math.abs(((tzOffsetHours(z) - lng / 15) % 24 + 36) % 24 - 12); return d <= 4; };
    if (fits(tz)) return tz;
    const home = [phoneTz(), Session.getScriptTimeZone()].filter(function (z) { return z && fits(z); })[0];
    return home || tz;
  }
  const recent = (logs || []).filter(function (l) { return l.trip_id === trip.id && l.timezone && Date.now() - new Date(l.logged_at).getTime() < 6 * 3600000; })
    .sort(function (a, b) { return String(a.logged_at).localeCompare(String(b.logged_at)); }).slice(-1)[0];
  const seen = String(PropertiesService.getScriptProperties().getProperty('PHONE_TZ') || '').split('|');
  if (recent && !(seen[0] && +seen[1] > new Date(recent.logged_at).getTime())) return recent.timezone;
  return phoneTz(6) || tz;
}
/** Now, on that clock: until 4am it's still last night, like the app. */
function logClock(tz, now) {
  const time = Utilities.formatDate(now, tz, 'HH:mm'), d = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  return { time: time, day: time < '04:00' ? shiftDay(d, -1) : d };
}
/** A day's own rows that aren't stops: the totals and the night's line. */
function notAStop(l) { return l.category === 'Totals' || l.category === 'Nightly'; }

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

const ACTIONS = {
  /** Everything the app needs on load. */
  bootstrap: function (p) {
    rememberPhoneTz(p && p.tz);
    return {
      stamps: true,  // and can keep stamps (same idea)
      timeline: true,   // takes many Timeline walks at once (the tracks action)
      rides: true,   // this script knows rides from walks (the app keeps rides back until it does)
      trips: readTable('Trips'),
      items: readTable('Items'),
      plan: readTable('Plan'),
      log: readTable('Log'),
      artifacts: hasTab('Artifacts') ? readTable('Artifacts') : [],
      chapters: hasTab('Chapters') ? readTable('Chapters') : [],
      shares: hasTab('Shares') ? readTable('Shares') : [],
      reactions: hasTab('Reactions') ? readTable('Reactions') : [],
      inbox: hasTab('Inbox') ? readTable('Inbox') : [],
      tracks: hasTab('Tracks') ? readTable('Tracks') : undefined,   // missing = setup hasn't been run (the app keeps walks on the phone until then)
      carousels: hasTab('Carousels') ? readTable('Carousels') : [],   // the tab is made on the first save
      places: !!PropertiesService.getScriptProperties().getProperty('PLACES_KEY'),
    };
  },

  /** For the iPhone Shortcut: { "Trip name": "trip_id", ..., "Someday": "someday" } */
  tripMenu: function () {
    const today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
    const trips = readTable('Trips')
      .filter(function (t) { return !t.end || t.end >= today; })
      .sort(function (a, b) { return String(a.start || '9999').localeCompare(String(b.start || '9999')); });
    const menu = {};
    trips.forEach(function (t) { menu[t.name] = t.id; });
    menu['Someday'] = 'someday';
    return menu;
  },

  /** Add an item from pasted text / a Maps link. Works from GET (Shortcut) or POST (app). */
  add: function (p) {
    return withLock(function () {
      const tripId = resolveTripParam(p.trip);
      const id = p.id ? String(p.id) : newId('it');
      const existing = findRow('Items', id);
      if (existing) return existing.obj; // idempotent for the offline queue

      const text = String(p.text || '').trim();
      // Nothing to save (e.g. a shortcut whose link didn't come through): say so instead of adding "Untitled"
      if (!text && !p.title && !p.from_code && !p.to_code) throw new Error('Nothing came through to save — no link or text. Got: ' + receivedSummary(p));
      const resolved = text ? resolveText(text) : {};
      const now = new Date().toISOString();
      const item = {
        id: id,
        trip_id: tripId,
        kind: p.kind || resolved.kind || 'idea',
        category: p.category || resolved.category || '',
        title: p.title || resolved.title || text || 'Untitled',
        city: resolved.city || '', region: resolved.region || '', country: resolved.country || '',
        address: resolved.address || '',
        lat: resolved.lat != null ? resolved.lat : '', lng: resolved.lng != null ? resolved.lng : '',
        place_id: resolved.place_id || '',
        maps_url: resolved.maps_url || '',
        hours: resolved.hours || '',
        website: resolved.website || '',
        types: resolved.types || '',
        day: p.day || '', start_time: p.start_time || '', end_time: p.end_time || '',
        end_day: p.end_day || '',
        parent_id: p.parent_id || '',
        seq: p.seq != null ? String(p.seq) : '',
        priority: p.priority || '',
        from_code: p.from_code || '', to_code: p.to_code || '',
        confirmation: p.confirmation || '',
        status: 'open',
        source: text,
        notes: p.notes || '',
        created: now, updated: now,
      };

      // A stop inside a tour takes the tour's day
      if (item.parent_id && !item.day) {
        const parent = findRow('Items', item.parent_id);
        if (parent) item.day = parent.obj.day || '';
      }

      // Same place already saved to this trip? Return it instead of a duplicate.
      // (Tour stops are allowed to repeat places saved elsewhere.)
      if (item.place_id && !item.parent_id) {
        const dupe = readTable('Items').filter(function (i) {
          return i.place_id === item.place_id && i.trip_id === tripId && !i.parent_id;
        })[0];
        if (dupe) { dupe._duplicate = true; return dupe; }
      }
      fillAirports(item, item);
      if (!p.title && !text && (item.from_code || item.to_code)) item.title = [item.from_code, item.to_code].filter(String).join(' → ');
      appendObj('Items', item);
      return item;
    });
  },

  /* ---------------- Travelogue ---------------- */

  /** Log a stop. Links to a planned item if one matches (by item, Google place, or within ~75 m). */
  addLog: function (p) {
    return withLock(function () {
      const id = p.id ? String(p.id) : newId('lg');
      const existing = findRow('Log', id);
      if (existing) return existing.obj;

      const tripId = String(p.trip || '');
      const now = new Date().toISOString();
      let item = null;
      if (p.item_id) { const f = findRow('Items', p.item_id); item = f ? f.obj : null; }

      let r = {};
      if (!item && p.place_id) {
        // a place picked from "Around you": the app already has its details
        r = { title: p.title, lat: num(p.lat), lng: num(p.lng), place_id: String(p.place_id),
              address: p.address || '', city: p.city || '', maps_url: p.maps_url || '' };
      } else if (item) {
        r = { title: item.title, lat: item.lat, lng: item.lng, place_id: item.place_id,
              address: item.address, maps_url: item.maps_url, city: item.city };
      } else if (p.text) {
        r = resolveText(String(p.text));
      }
      // A typed name logged with the phone's location keeps that location
      if ((r.lat === undefined || r.lat === '') && p.lat !== undefined && p.lat !== '') { r.lat = +p.lat; r.lng = +p.lng; }

      let origin = item ? 'planned' : 'found';
      if (!item) {
        const items = readTable('Items').filter(function (i) { return i.trip_id === tripId; });
        let match = r.place_id ? items.filter(function (i) { return i.place_id === r.place_id; })[0] : null;
        if (!match && r.lat !== undefined && r.lat !== '') {
          let best = null, bestD = 75;
          items.forEach(function (i) {
            if (i.lat === '' || i.lng === '') return;
            // a Google place you picked is that place: never swap it for a different saved place next door
            // (Melabúðin got logged as Brauð & Co, 35 m away, Oct 2026)
            if (r.place_id && i.place_id && i.place_id !== r.place_id) return;
            const d = metersBetween(+r.lat, +r.lng, +i.lat, +i.lng);
            if (d < bestD) { best = i; bestD = d; }
          });
          match = best;
        }
        if (match) { item = match; origin = 'planned'; }
      }

      const log = {
        id: id, trip_id: tripId, item_id: item ? item.id : '',
        parent_id: p.parent_id || '', day: p.day || '', seq: p.seq != null ? String(p.seq) : '',
        time: p.time || '', mode: p.mode || '',
        title: p.title || r.title || (item && item.title) || p.text || 'Somewhere',
        place_id: r.place_id || '', lat: r.lat != null ? r.lat : '', lng: r.lng != null ? r.lng : '',
        address: r.address || '', city: r.city || '', maps_url: r.maps_url || '',
        origin: origin, note: p.note || '', would_return: p.would_return || '',
        category: p.category || (item && item.category) || r.category || '',
        logged_at: p.logged_at || now, timezone: p.timezone || '', created: now, updated: now,
        here_lat: p.here_lat != null ? String(p.here_lat) : '', here_lng: p.here_lng != null ? String(p.here_lng) : '',
      };
      if (log.here_lat && headersOf(sheet('Log')).indexOf('here_lat') < 0) setup();   // old Sheet: add the new columns
      appendObj('Log', log);
      if (item && item.status !== 'done') updateRow('Items', item.id, { status: 'done', updated: now });
      return log;
    });
  },

  updateLog: function (p) {
    return withLock(function () {
      const patch = parsePatch(p.patch);
      patch.updated = new Date().toISOString();
      return updateRow('Log', p.id, patch);
    });
  },

  deleteLog: function (p) {
    return withLock(function () {
      const f = findRow('Log', p.id);
      if (!f) return { id: p.id };
      const itemId = f.obj.item_id;
      deleteRow('Log', p.id);
      // Its photos, sounds and souvenirs go too (files to the Drive trash, so they can still be recovered)
      if (hasTab('Artifacts')) readTable('Artifacts').filter(function (a) { return a.log_id === String(p.id); })
        .forEach(function (a) { trashFile(a.file_id); deleteRow('Artifacts', a.id); });
      // If nothing else logs that planned item, mark it open again
      if (itemId && !readTable('Log').some(function (l) { return l.item_id === itemId; })) {
        try { updateRow('Items', itemId, { status: 'open', updated: new Date().toISOString() }); } catch (e) {}
      }
      return { id: p.id };
    });
  },

  /** Keep a photo, sound or souvenir with a logged stop. The file (b64) goes to Drive; the row to Artifacts. */
  upload: function (p) {
    if (!hasTab('Artifacts') || headersOf(sheet('Artifacts')).indexOf('look') < 0) setup();
    const id = String(p.id || newId('ar'));
    const existing = findRow('Artifacts', id);
    if (existing) return existing.obj;
    const kind = ['photo', 'sound', 'souvenir', 'stamp', 'poster'].indexOf(p.kind) >= 0 ? p.kind : 'photo';
    const log = p.log_id ? findRow('Log', p.log_id) : null;
    const tripId = String(p.trip || (log && log.obj.trip_id) || '');
    let fileId = '', mime = String(p.mime || '');
    if (p.b64) {
      const bytes = Utilities.base64Decode(String(p.b64));
      const ext = /png/.test(mime) ? 'png' : /jpe?g/.test(mime) ? 'jpg' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /webm/.test(mime) ? 'webm' : /ogg/.test(mime) ? 'ogg' : 'bin';
      const when = p.day || (log && (log.obj.day || String(log.obj.logged_at).slice(0, 10))) || Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
      const name = [when, (log && log.obj.title) || p.title || (kind === 'stamp' ? 'Stamp' : 'Stop'), kind === 'souvenir' ? (p.title || 'souvenir') : kind]
        .join(' · ').replace(/[\/:*?"<>|]/g, '-').slice(0, 120) + '.' + ext;
      const file = tripFolder(tripId).createFile(Utilities.newBlob(bytes, mime || 'application/octet-stream', name));
      fileId = file.getId();
    }
    const now = new Date().toISOString();
    const row = { id: id, log_id: String(p.log_id || ''), trip_id: tripId, kind: kind, title: p.title || '', note: p.note || '',
      file_id: fileId, mime: fileId ? mime : '', duration: p.duration || '', seq: p.seq != null ? String(p.seq) : '', created: now, updated: now,
      day: p.day || '', lat: p.lat != null ? String(p.lat) : '', lng: p.lng != null ? String(p.lng) : '', look: p.look || '' };
    withLock(function () { if (!findRow('Artifacts', id)) appendObj('Artifacts', row); });
    return row;
  },

  /** A kept file, read back privately through the script: { mime, b64 }. */
  /** A carousel, new or changed (the whole row each time; an older copy arriving late never replaces a newer one). */
  saveCarousel: function (p) {
    const c = p.carousel || {};
    if (!c.id || !c.trip_id) throw new Error('Nothing to save');
    if (String(c.data || '').length > 49000) throw new Error('That carousel is too big for one cell');
    if (!hasTab('Carousels')) setup();
    return withLock(function () {
      const f = findRow('Carousels', c.id);
      if (!f) { appendObj('Carousels', c); return findRow('Carousels', c.id).obj; }
      return String(f.obj.updated) > String(c.updated) ? f.obj : updateRow('Carousels', c.id, c);
    });
  },
  deleteCarousel: function (p) {
    if (hasTab('Carousels')) withLock(function () { deleteRow('Carousels', p.id); });
    return { id: p.id };
  },
  file: function (p) {
    const f = findRow('Artifacts', p.id);
    if (!f || !f.obj.file_id) throw new Error('No file for that');
    const blob = DriveApp.getFileById(f.obj.file_id).getBlob();
    return { mime: f.obj.mime || blob.getContentType(), b64: Utilities.base64Encode(blob.getBytes()) };
  },

  updateArtifact: function (p) {
    return withLock(function () {
      const patch = parsePatch(p.patch);
      ['file_id', 'mime', 'log_id', 'trip_id', 'kind'].forEach(function (k) { delete patch[k]; });
      patch.updated = new Date().toISOString();
      return updateRow('Artifacts', p.id, patch);
    });
  },

  deleteArtifact: function (p) {
    const f = findRow('Artifacts', p.id);
    if (!f) return { id: p.id };
    trashFile(f.obj.file_id);
    withLock(function () { deleteRow('Artifacts', p.id); });
    return { id: p.id };
  },

  /** Save a new order: ids in order → seq 0, 1, 2… */
  reorder: function (p) {
    return withLock(function () {
      const sheetName = p.sheet === 'Log' ? 'Log' : 'Items';
      const ids = Array.isArray(p.ids) ? p.ids : String(p.ids || '').split(',');
      ids.filter(String).forEach(function (id, i) {
        try { updateRow(sheetName, id, { seq: String(i) }); } catch (e) {}
      });
      return { ok: true };
    });
  },

  /** Routed lines between points, cached in the Routes tab so each leg is only paid for once. */
  routes: function (p) {
    const legs = Array.isArray(p.legs) ? p.legs : parsePatch(p.legs);
    const key = PropertiesService.getScriptProperties().getProperty('PLACES_KEY');
    const cache = {};
    readTable('Routes').forEach(function (r) { cache[r.key] = r; });
    const fresh = [];
    const out = (legs || []).map(function (leg) {
      const k = routeKey(leg);
      if (cache[k]) return { polyline: cache[k].polyline, duration: cache[k].duration, distance: cache[k].distance };
      if (!key) return null;
      try {
        const r = computeRoute(leg, key);
        if (r) { cache[k] = r; fresh.push({ key: k, polyline: r.polyline, duration: r.duration, distance: r.distance, created: new Date().toISOString() }); }
        return r;
      } catch (e) { return { error: String(e.message || e) }; }
    });
    if (fresh.length) withLock(function () { fresh.forEach(function (r) { appendObj('Routes', r); }); });
    return out;
  },

  /** Places right around a spot, closest first (the "Around you" list in I'm here). */
  nearby: function (p) {
    const key = PropertiesService.getScriptProperties().getProperty('PLACES_KEY');
    const lat = num(p.lat), lng = num(p.lng);
    if (!key || lat === '' || lng === '') return [];
    return placesNearby(lat, lng, Math.min(num(p.radius) || 80, 1500), key, p.only === 'stations');
  },

  /** For the "I'm here" Shortcut: log to today's trip, in one request. Either a place shared from Google Maps
      (text=the link) or where the phone is (lat, lng). Stamped with the moment it arrives.
      GET ?action=here&token=…&format=text&(text=…|lat=…&lng=…)[&note=…][&trip=…] */
  here: function (p) {
    let lat = num(p.lat), lng = num(p.lng);
    // a shared Google Maps link: look the place up first
    let shared = null;
    if (p.text && /https?:\/\//.test(String(p.text))) {
      shared = resolveText(String(p.text));
      if (shared.lat !== undefined && shared.lat !== '') { lat = num(shared.lat); lng = num(shared.lng); }
    }
    if (lat === '' || lng === '') {
      if (!shared) throw new Error('No location came through');
      // say why, so a failure can be traced from the notification alone
      const why = shared.lookup_error ? 'lookup said: ' + shared.lookup_error
        : shared.expanded && shared.expanded !== String(p.text).match(/https?:\/\/\S+/)[0] ? 'it led to ' + String(shared.expanded).slice(0, 160)
        : 'the link didn’t open';
      throw new Error('Couldn’t find where that link points (' + why + ')');
    }
    // the trip happening today (a day either side counts, for travel days)
    let trip = null, day = '', tz = 'UTC', time = '';
    const at = new Date();
    readTable('Trips').forEach(function (t) {
      if (trip || !t.start) return;
      if (p.trip && t.id !== p.trip) return;
      const z = tapTz(t, lng), c = logClock(z, at);
      if (c.day >= shiftDay(t.start, -1) && c.day <= shiftDay(t.end || t.start, 1)) { trip = t; day = c.day; tz = z; time = c.time; }
    });
    if (!trip) return 'No trip is happening today, so nothing was logged.';
    const nowIso = at.toISOString();

    // standing at (or sharing) something already saved to the trip?
    let item = null, best = shared ? 40 : 60;
    readTable('Items').forEach(function (i) {
      if (i.trip_id !== trip.id || i.kind === 'fixed' && /^(flight|stay)$/i.test(i.category)) return;
      if (shared && shared.place_id && i.place_id === shared.place_id) { item = i; best = -1; return; }
      if (best < 0 || i.lat === '' || i.lng === '') return;
      const d = metersBetween(lat, lng, +i.lat, +i.lng);
      if (d < best) { best = d; item = i; }
    });
    let place = shared && shared.title ? { place_id: shared.place_id || '', title: shared.title, lat: lat, lng: lng,
      address: shared.address || '', city: shared.city || '', maps_url: shared.maps_url || '', category: shared.category || '' } : null;
    // Places Google lists around you, closest first (the same name twice counts once)
    let around = [];
    if (!item && !place) {
      const key = PropertiesService.getScriptProperties().getProperty('PLACES_KEY');
      if (key) { try { around = placesNearby(lat, lng, 60, key); } catch (e) {} }
      const seen = {};
      around = around.filter(function (n) { const k = String(n.title).toLowerCase(); if (seen[k]) return false; seen[k] = 1; return true; });
    }
    // The shortcut sends back the one you chose from its list
    const PIN = '📍 ', JUST = PIN + 'Just this spot';
    let picked = String(p.pick || '').trim(), justHere = false;
    if (picked) {
      if (picked === JUST.trim() || picked === JUST) justHere = true;
      else {
        const want = picked.replace(/^📍\s*/, '');
        place = around.filter(function (n) { return n.title === want; })[0] || null;
      }
    }
    // A close call (two or more places about equally near) and the shortcut can ask: send it the list instead of guessing
    const closeCall = !item && !place && !picked && p.ask && around.length >= 2 && (around[1].dist - around[0].dist) < 25;
    if (!item && !place && !justHere && !closeCall) place = around[0] || null;
    // nothing listed here: name the spot by its street, else neighbourhood, else town (as the app's "Just this spot")
    let spot = null;
    if (!item && !place && !closeCall) spot = spotName(lat, lng);
    const title = item ? item.title : place ? place.title : spot ? spot.title : 'Somewhere';

    // a second tap at the same spot within half an hour doesn't log twice. Checked and written under one lock,
    // so taps that arrive together (a double or triple tap) can't each slip past the check.
    return withLock(function () {
    const today = readTable('Log').filter(function (l) { return l.trip_id === trip.id && l.day === day && !l.parent_id && !notAStop(l); });
    const seqNext = today.reduce(function (m, l) { return l.seq === '' || isNaN(+l.seq) ? m : Math.max(m, +l.seq); }, -1) + 1;
    const last = today.sort(function (a, b) { return (+a.seq || 0) - (+b.seq || 0); }).slice(-1)[0];
    if (last && (Date.now() - new Date(last.logged_at).getTime()) < 30 * 60000 &&
        ((item && last.item_id === item.id) || (place && last.place_id === place.place_id) ||
         (last.lat !== '' && metersBetween(lat, lng, +last.lat, +last.lng) < 40))) {
      return 'Already logged ' + last.title + '.';
    }
    if (closeCall) {
      // one line per choice; every line starts with 📍 so the shortcut knows this is a list, not a result
      return around.slice(0, 6).map(function (n) { return PIN + n.title; }).concat([JUST]).join('\n');
    }

    const log = ACTIONS.addLog({
      trip: trip.id, day: day, seq: seqNext, time: time, timezone: tz, logged_at: nowIso, note: p.note || '',
      item_id: item ? item.id : undefined,
      place_id: place ? place.place_id : undefined, title: place ? place.title : (item ? undefined : title),
      lat: place ? place.lat : lat, lng: place ? place.lng : lng,
      here_lat: shared ? undefined : lat, here_lng: shared ? undefined : lng,
      address: place ? place.address : '', city: place ? place.city : spot ? spot.city : '', maps_url: place ? place.maps_url : '',
      category: place ? place.category : '',
    });
    return 'Logged ' + log.title + ' (' + trip.name + ').';
    });
  },

  /** The one-tap shortcuts (On my way, Wandering, Back at the hotel), the same as the app's bottom bar.
      POST {action:'quick', token, format:'text', what:'onway'|'wander'|'home'|'night'[, text]}. night = one line about the day (text). Logs to the trip happening today;
      until 4am counts as last night, like the app. Returns a sentence for the shortcut's notification. */
  quick: function (p) {
    const what = String(p.what || '').toLowerCase().replace(/[^a-z]/g, '');
    const kind = /^(onway|onmyway|leaving|leave)$/.test(what) ? 'onway' : /^(wander|wandering)$/.test(what) ? 'wander'
      : /^(home|hotel|back|backathotel|stay)$/.test(what) ? 'home' : /^(night|nightly|line|tonight)$/.test(what) ? 'night' : '';
    if (!kind) throw new Error('Unknown shortcut: ' + (p.what || 'nothing') + ' (use onway, wander, home or night)');
    const now = new Date();
    // the trip happening today (a day either side counts, for travel days)
    let trip = null, day = '', time = '', tz = 'UTC';
    const recentLogs = readTable('Log').slice(-40);
    readTable('Trips').forEach(function (t) {
      if (trip || !t.start) return;
      if (p.trip && t.id !== p.trip) return;
      const z = tapTz(t, null, recentLogs), c = logClock(z, now);
      if (c.day >= shiftDay(t.start, -1) && c.day <= shiftDay(t.end || t.start, 1)) { trip = t; day = c.day; time = c.time; tz = z; }
    });
    if (!trip) return 'No trip is happening today, so nothing was logged.';
    const clock = quickClock(time);

    return withLock(function () {
      const seqOf = function (l) { return l.seq === '' || l.seq == null ? 9999 : +l.seq; };
      const isMarker = function (l) { return (l.category === 'Wandering' || l.category === 'Leaving') && (l.lat === '' || l.lat == null); };
      const logs = readTable('Log').filter(function (l) { return l.trip_id === trip.id && l.day === day && !notAStop(l); });
      const tops = logs.filter(function (l) { return !l.parent_id; }).sort(function (a, b) { return seqOf(a) - seqOf(b); });
      const last = tops[tops.length - 1];
      const recent = function (cat) {
        return logs.some(function (l) { return l.category === cat && (now - new Date(l.logged_at || l.created).getTime()) < 3 * 60000; });
      };
      const seqs = tops.map(seqOf).filter(function (x) { return x < 9999; });
      const seq = tops.length ? Math.max.apply(null, seqs.concat([-1])) + 1 : 0;
      const base = { trip: trip.id, day: day, seq: seq, time: time, timezone: tz, logged_at: now.toISOString() };

      if (kind === 'night') {
        const text = String(p.text || '').trim();
        if (!text) return 'Nothing was written, so nothing was saved.';
        const mine = readTable('Log').filter(function (l) { return l.trip_id === trip.id && l.day === day && l.category === 'Nightly'; })[0];
        if (mine) {
          if (String(mine.note).split('\n').indexOf(text) >= 0) return 'Already saved that line.';
          updateRow('Log', mine.id, { note: mine.note ? mine.note + '\n' + text : text, updated: now.toISOString() });
          return 'Added to tonight’s line.';
        }
        ACTIONS.addLog({ trip: trip.id, day: day, seq: '', title: 'Tonight', category: 'Nightly', note: text, timezone: tz, logged_at: now.toISOString() });
        return 'Saved tonight’s line.';
      }
      if (kind === 'onway') {
        if (last && last.category === 'Leaving' && isMarker(last)) return 'Already on your way since ' + quickClock(last.time) + '.';
        if (recent('Leaving')) return 'Already got that.';
        const from = tops.slice().reverse().filter(function (l) { return !isMarker(l); })[0];
        ACTIONS.addLog(Object.assign(base, { title: 'On my way', category: 'Leaving' }));
        return 'Left ' + (from ? from.title : 'there') + ' at ' + clock + '.';
      }
      if (kind === 'wander') {
        if (last && last.category === 'Wandering' && isMarker(last)) return 'Already wandering since ' + quickClock(last.time) + '.';
        if (recent('Wandering')) return 'Already got that.';
        ACTIONS.addLog(Object.assign(base, { title: 'Out wandering', category: 'Wandering' }));
        return 'Out wandering from ' + clock + '.';
      }
      // home: the stay for today
      const stays = readTable('Items').filter(function (i) {
        return i.trip_id === trip.id && i.kind === 'fixed' && !i.parent_id && /^(stay|hotel|lodging|airbnb|hostel)$/i.test(i.category || '');
      });
      const night = function (d) {
        return stays.filter(function (i) { return i.day && i.day <= d && (i.end_day ? d < i.end_day : d === i.day); })[0];
      };
      // a moving day: the stay you're checking out of until 2pm, the one you're checking into after (as the app)
      const tonight = night(day), lastNight = night(shiftDay(day, -1));
      const st = tonight && lastNight && tonight !== lastNight
        ? (time >= '04:00' && time < '14:00' ? lastNight : tonight) : tonight || lastNight;
      if (!st) return 'No stay is booked for tonight on ' + trip.name + ', so nothing was logged.';
      const lastStop = tops.slice().reverse().filter(function (l) { return !isMarker(l); })[0];
      if (lastStop && lastStop.item_id === st.id) return 'Already back at ' + st.title + '.';
      ACTIONS.addLog(Object.assign(base, { item_id: st.id, category: st.category || 'Stay' }));
      return 'Back at ' + st.title + ', ' + clock + '.';
    });
  },

  /** A recorded walk. Two ways in:
      - the iPhone Share Sheet shortcut: POST {action:'track', token, format:'text', gpx:<the .gpx file's text>[, trip, title]}
        → the file is read here, and the shortcut gets back one sentence.
      - the app: POST {action:'track', token, track:{…}} with the walk already worked out on the phone (it's much smaller).
      The id comes from the walk itself (start time, point count, first spot), so sending the same file twice saves it once. */
  track: function (p) {
    let rows, base = '';
    if (p.gpx || p.gpx64 || p.gpxzip) {
      const text = gpxText(p);
      // the same shortcut can share Google Maps' Timeline export
      if (/^\s*[\[{]/.test(text)) return timelineIn(text, p);
      const raw = gpxPoints(text);
      if (raw.length < 2) {
        // say what arrived, so a shortcut sending the wrong thing (the file's name, an empty value) is easy to spot
        const peek = text.replace(/\s+/g, ' ').trim().slice(0, 60);
        const why = 'No walk in that file: it had ' + raw.length + ' point' + (raw.length === 1 ? '' : 's') +
          '. The shortcut sent ' + text.length + ' characters' + (peek ? ', starting "' + peek + '"' : '') + '.';
        if (p.format === 'text') return why;
        throw new Error(why);
      }
      // a recording left running all day comes back as several walks
      rows = trackSummaries(raw);
      base = rows[0].id.split('_').slice(0, 2).join('_');
      rows.forEach(function (r) { r.title = String(p.title || '').trim(); });
    } else {
      const one = parsePatch(p.track);
      if (!one || !one.polyline) throw new Error('No walk was sent');
      rows = [one];
      base = String(p.replaces || '');
    }
    const trips = readTable('Trips').filter(function (t) { return t.start; });
    const asked = p.trip && String(p.trip).toLowerCase() !== 'auto' ? resolveTripParam(p.trip) : '';
    const dayWord = function (d) { return Utilities.formatDate(new Date(d + 'T12:00:00Z'), 'UTC', 'EEE d MMM'); };
    const lenWords = function (m) { return (m / 1000).toFixed(1) + ' km (' + (m / 1609.344).toFixed(1) + ' mi)'; };
    const minWords = function (m) { m = Math.round(m); return m >= 60 ? Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '') : m + ' min'; };
    // which trip: the one asked for, else the one happening on the walk's own day (a day either side counts)
    const place = function (row) {
      const want = asked || row.trip_id || '';
      const startAt = row.start ? new Date(row.start) : new Date();
      let trip = null, day = '';
      trips.forEach(function (t) {
        if (trip || (want && t.id !== want)) return;
        const tz = t.timezone || 'UTC';
        let d = Utilities.formatDate(startAt, tz, 'yyyy-MM-dd');
        if (Utilities.formatDate(startAt, tz, 'HH:mm') < '04:00') d = shiftDay(d, -1);   // until 4am it's still last night
        if (want || (d >= shiftDay(t.start, -1) && d <= shiftDay(t.end || t.start, 1))) { trip = t; day = d; }
      });
      if (!trip) return { missing: Utilities.formatDate(startAt, Session.getScriptTimeZone(), 'yyyy-MM-dd') };
      const tz = trip.timezone || 'UTC';
      row.trip_id = trip.id;
      if (!row.day || !p.track) row.day = day;
      row.timezone = tz;
      if (row.start) row.start_time = Utilities.formatDate(new Date(row.start), tz, 'HH:mm');
      if (row.end) row.end_time = Utilities.formatDate(new Date(row.end), tz, 'HH:mm');
      return { trip: trip };
    };
    const placed = rows.map(place);
    const ok = rows.filter(function (r, k) { return placed[k].trip; });
    if (!ok.length) {
      if (p.format === 'text') return 'That walk was on ' + dayWord(placed[0].missing) + ', and no trip covers that day, so it wasn\'t saved.';
      throw new Error('No trip covers ' + placed[0].missing);
    }
    return withLock(function () {
      if (headersOf(sheet('Tracks')).indexOf('kind') < 0) setup();   // old Sheet: add the new column
      // the same recording read before but split differently: pieces that no longer exist go
      if (base) {
        const now2 = ok.map(function (r) { return r.id; }).concat(Array.isArray(p.keep) ? p.keep : []);
        readTable('Tracks').filter(function (k) { return (k.id === base || k.id.indexOf(base + '_') === 0) && now2.indexOf(k.id) < 0; })
          .forEach(function (k) { deleteRow('Tracks', k.id); });
      }
      const done = ok.map(function (row) {
        const have = findRow('Tracks', row.id);
        if (have) {
          // the same walk again: read afresh (the reading improves now and then), keeping its name and note
          if (row.kind && have.obj.kind && have.obj.kind !== 'ride') row.kind = have.obj.kind;   // you said it was a train (or bus, or car)
          const keepNames = { title: have.obj.title, note: have.obj.note, created: have.obj.created, updated: new Date().toISOString() };
          const fresh = Object.assign({}, row, keepNames);
          const same = ['distance_m', 'duration_min', 'start', 'end', 'polyline', 'stays', 'kind'].every(function (k) { return String(have.obj[k] == null ? '' : have.obj[k]) === String(fresh[k] == null ? '' : fresh[k]); });
          if (same) { const o = have.obj; o._duplicate = true; return { how: 'same', row: o }; }
          return { how: 'updated', row: updateRow('Tracks', row.id, fresh) };
        }
        const now = new Date().toISOString();
        row.created = row.created || now; row.updated = now;
        appendObj('Tracks', row);
        return { how: 'saved', row: row };
      });
      if (p.format !== 'text') return p.track ? done[0].row : done.map(function (x) { return x.row; });
      const count = function (list) {
        const n = list.filter(function (x) { return x.row.kind; }).length, w = list.length - n;
        return [w ? w + (w === 1 ? ' walk' : ' walks') : '', n ? n + (n === 1 ? ' ride' : ' rides') : ''].filter(String).join(' and ');
      };
      const line = function (r) { return (done.length > 1 && r.kind ? ({ train: 'Train, ', bus: 'Bus, ', car: 'Car, ' }[r.kind] || 'Ride, ') : '') + dayWord(r.day) + ': ' + lenWords(+r.distance_m) + (r.kind ? ', took ' : ', out for ') + minWords(+r.duration_min) + (r.start_time ? ' from ' + quickClock(r.start_time) : ''); };
      if (done.length === 1) {
        const x = done[0];
        if (x.how === 'same') return 'Already saved that walk (' + dayWord(x.row.day) + ').';
        return (x.how === 'updated' ? 'Updated your walk on ' : 'Saved your walk on ') + line(x.row) + '.';
      }
      const fresh = done.filter(function (x) { return x.how !== 'same'; }).length;
      return (fresh ? 'That recording was ' + count(done) + ':\n' : 'Already saved those ' + count(done) + ':\n') +
        done.map(function (x) { return '• ' + line(x.row); }).join('\n') +
        (rows.length > ok.length ? '\n(' + (rows.length - ok.length) + ' more fell outside your trips.)' : '');
    });
  },

  updateTrack: function (p) {
    const patch = parsePatch(p.patch);
    const keep = {};
    ['title', 'note', 'day', 'kind'].forEach(function (k) { if (k in patch) keep[k] = patch[k]; });
    keep.updated = new Date().toISOString();
    return withLock(function () { return updateRow('Tracks', p.id, keep); });
  },

  deleteTrack: function (p) {
    return withLock(function () {
      deleteRow('Tracks', p.id);
      // a Timeline walk you removed stays removed: the next export won't bring it back
      if (String(p.id).indexOf('tl_') === 0 && !p.replaced) skipTimeline(p.id);
      return { id: p.id };
    });
  },

  /** Many walks and rides from Timeline at once, already worked out on the phone: {rows: [track, …]}. */
  tracks: function (p) {
    const rows = (Array.isArray(p.rows) ? p.rows : []).filter(function (r) { return r && /^tl_/.test(r.id || '') && r.polyline && r.trip_id; });
    return withLock(function () { return saveTimeline(rows).rows; });
  },

  /** Steps and distance from Apple Health, sent by the Health shortcut: {text: 'Nov 3, 2026 at 12:56 AM9861\n…'}. Goes into each day's
      totals; the riding numbers there are kept. Days outside every trip are left out. */
  health: function (p) {
    const got = healthDays(p.text, p.unit);
    if (!got.days.length) {
      const peek = String(p.text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const why = 'No days in that. ' + (peek ? 'The shortcut sent "' + peek + '"' : 'The shortcut sent nothing') + '.';
      if (p.format === 'text') return why;
      throw new Error(why);
    }
    const trips = readTable('Trips').filter(function (t) { return t.start; });
    return withLock(function () {
      const log = readTable('Log').filter(function (l) { return l.category === 'Totals'; }), saved = [];
      got.days.forEach(function (x) {
        const trip = trips.filter(function (t) { return x.day >= t.start && x.day <= (t.end || t.start); })[0];
        if (!trip) return;
        const cur = log.filter(function (l) { return l.trip_id === trip.id && l.day === x.day; })[0];
        const old = cur ? parsePatch(cur.note) : {}, now = Object.assign({}, old);
        if (x.steps) now.steps = x.steps;
        if (x.walk_m) now.walk_m = x.walk_m;
        saved.push(x);
        if (cur && JSON.stringify(old) === JSON.stringify(now)) return;
        if (cur) updateRow('Log', cur.id, { note: JSON.stringify(now), updated: new Date().toISOString() });
        else ACTIONS.addLog({ trip: trip.id, day: x.day, seq: '', title: 'Day totals', category: 'Totals', note: JSON.stringify(now), timezone: trip.timezone || '', logged_at: new Date().toISOString() });
      });
      if (p.format !== 'text') return { days: saved.length };
      if (!saved.length) return 'Got ' + got.days.length + ' days from Health, but none of them are on a trip.';
      const z = saved[saved.length - 1];
      return 'Health: ' + saved.length + (saved.length === 1 ? ' day' : ' days') + ' saved. ' + Utilities.formatDate(new Date(z.day + 'T12:00:00Z'), 'UTC', 'EEE d MMM') + ': ' +
        [z.steps ? z.steps.toLocaleString('en-US') + ' steps' : '', z.walk_m ? (z.walk_m / 1000).toFixed(1) + ' km (' + (z.walk_m / 1609.344).toFixed(1) + ' mi)' : ''].filter(String).join(', ') + '.';
    });
  },

  /** Preview a link without saving (used by the capture sheet). */
  resolve: function (p) { return resolveText(String(p.text || '')); },

  updateItem: function (p) {
    const patch = parsePatch(p.patch);
    // A pasted Maps link sets where this is (a tour's pickup, an event's venue) without renaming it.
    // Looked up before taking the Sheet's lock, so other saves don't wait on Google.
    if (patch._link) {
      const r = resolveText(String(patch._link));
      LOCATION_FIELDS.forEach(function (k) { if (r[k] != null && r[k] !== '') patch[k] = r[k]; });
      if (!r.place_id && r.maps_url) patch.maps_url = r.maps_url;
    }
    delete patch._link;
    return withLock(function () {
      patch.updated = new Date().toISOString();
      const cur = findRow('Items', p.id);
      if (cur && ('from_code' in patch || 'to_code' in patch)) fillAirports(Object.assign({}, cur.obj, patch), patch, cur.obj);
      return updateRow('Items', p.id, patch);
    });
  },

  deleteItem: function (p) {
    return withLock(function () {
      // Stops inside a deleted tour stay saved, just no longer nested
      const now = new Date().toISOString();
      readTable('Items').filter(function (i) { return i.parent_id === p.id; })
        .forEach(function (i) { updateRow('Items', i.id, { parent_id: '', updated: now }); });
      deleteRow('Items', p.id);
      return { id: p.id };
    });
  },

  /** Move many items at once (e.g. Someday → a new trip). */
  attach: function (p) {
    return withLock(function () {
      const ids = Array.isArray(p.ids) ? p.ids : String(p.ids || '').split(',');
      const tripId = p.trip_id === 'someday' ? '' : String(p.trip_id || '');
      const now = new Date().toISOString();
      return ids.filter(String).map(function (id) {
        return updateRow('Items', id, { trip_id: tripId, updated: now });
      });
    });
  },

  addTrip: function (p) {
    return withLock(function () {
      const t = parsePatch(p.trip);
      const now = new Date().toISOString();
      const trip = {
        id: t.id || newId('tr'),
        name: t.name || 'New trip',
        destination: t.destination || '',
        start: t.start || '', end: t.end || '',
        timezone: t.timezone || '',
        notes: t.notes || '',
        created: now, updated: now,
      };
      if (findRow('Trips', trip.id)) return findRow('Trips', trip.id).obj;
      appendObj('Trips', trip);
      return trip;
    });
  },

  updateTrip: function (p) {
    return withLock(function () {
      const patch = parsePatch(p.patch);
      patch.updated = new Date().toISOString();
      return updateRow('Trips', p.id, patch);
    });
  },

  /** Deleting a trip sends its items back to Someday rather than deleting them. */
  deleteTrip: function (p) {
    return withLock(function () {
      const now = new Date().toISOString();
      readTable('Items').filter(function (i) { return i.trip_id === p.id; })
        .forEach(function (i) { updateRow('Items', i.id, { trip_id: '', day: '', updated: now }); });
      deleteRow('Trips', p.id);
      return { id: p.id };
    });
  },

  /** Re-run the Google lookup for an item (e.g. to refresh hours). */
  refreshItem: function (p) {
    // Ask Google first, without holding the Sheet: a lookup takes seconds, and other saves shouldn't wait on it
    const row = findRow('Items', p.id);
    if (!row) throw new Error('Not found: ' + p.id);
    const src = row.obj.maps_url || row.obj.source || row.obj.title;
    const r = resolveText(src);
    return withLock(function () {
      if (!findRow('Items', p.id)) throw new Error('Not found: ' + p.id);
      const patch = { updated: new Date().toISOString() };
      LOCATION_FIELDS.forEach(function (k) { if (r[k] != null && r[k] !== '') patch[k] = r[k]; });
      return updateRow('Items', p.id, patch);
    });
  },

  /** Re-run the Google lookup for saved places missing newer details. A few at a time; call until remaining is 0. */
  refreshAll: function (p) {
    const tripId = p.trip === 'someday' ? '' : String(p.trip || '');
    const todo = readTable('Items').filter(function (i) {
      return i.trip_id === tripId && i.maps_url && !i.types && i.kind !== 'fixed';
    });
    const batch = todo.slice(0, 15);
    const updated = batch.map(function (i) {
      try {
        const r = resolveText(i.maps_url);
        const patch = { updated: new Date().toISOString(), types: r.types || '-' };
        LOCATION_FIELDS.forEach(function (k) { if (r[k] != null && r[k] !== '') patch[k] = r[k]; });
        return withLock(function () { return updateRow('Items', i.id, patch); });
      } catch (e) { return null; }
    }).filter(Boolean);
    return { updated: updated, remaining: todo.length - batch.length };
  },

  /** Google's one-line description for places that don't have one yet. A few at a time; call until remaining is 0.
   *  Asks Google for that one field only (it's a top-tier field, so it's kept separate from the everyday lookups). */
  fillSummaries: function (p) {
    const key = PropertiesService.getScriptProperties().getProperty('PLACES_KEY');
    if (!key) return { updated: [], remaining: 0 };
    // Without the column the answers couldn't be kept, and every sync would ask Google again
    if (headersOf(sheet('Items')).indexOf('summary') === -1) throw new Error('Run setup to add the summary column');
    const tripId = p.trip === 'someday' ? '' : String(p.trip || '');
    const todo = readTable('Items').filter(function (i) {
      return i.trip_id === tripId && i.kind === 'place' && i.place_id && !i.summary;
    });
    const batch = todo.slice(0, 15);
    const updated = batch.map(function (i) {
      let text = '-';
      try {
        const res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places/' + encodeURIComponent(i.place_id), {
          headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'editorialSummary' }, muteHttpExceptions: true });
        if (res.getResponseCode() >= 400) return null;   // try again another time
        const j = JSON.parse(res.getContentText());
        if (j.editorialSummary && j.editorialSummary.text) text = j.editorialSummary.text;
      } catch (e) { return null; }
      return withLock(function () { return updateRow('Items', i.id, { summary: text }); });
    }).filter(Boolean);
    return { updated: updated, remaining: todo.length - updated.length };
  },

  /* ---------------- Chapters + review links ---------------- */

  addChapter: function (p) {
    return withLock(function () {
      const c = parsePatch(p.chapter);
      if (c.id && findRow('Chapters', c.id)) return findRow('Chapters', c.id).obj;
      const now = new Date().toISOString();
      const ch = { id: c.id || newId('ch'), trip_id: c.trip_id || '', name: c.name || 'Chapter', start: c.start || '', end: c.end || '',
                   radius_km: c.radius_km != null ? String(c.radius_km) : '', created: now, updated: now };
      appendObj('Chapters', ch);
      return ch;
    });
  },

  updateChapter: function (p) {
    return withLock(function () {
      const patch = parsePatch(p.patch);
      patch.updated = new Date().toISOString();
      return updateRow('Chapters', p.id, patch);
    });
  },

  /** Deleting a chapter turns off its review links. Items are never touched (a chapter is only a view). */
  deleteChapter: function (p) {
    return withLock(function () {
      const now = new Date().toISOString();
      readTable('Shares').filter(function (s) { return s.chapter_id === p.id && !s.revoked; })
        .forEach(function (s) { updateRow('Shares', s.id, { revoked: now }); });
      deleteRow('Chapters', p.id);
      return { id: p.id };
    });
  },

  addShare: function (p) {
    return withLock(function () {
      const s = parsePatch(p.share);
      if (s.id && findRow('Shares', s.id)) return findRow('Shares', s.id).obj;
      if (!s.token || String(s.token).length < 16) throw new Error('A review link needs a longer token');
      const sh = { id: s.id || newId('sh'), token: String(s.token), trip_id: s.trip_id || '', chapter_id: s.chapter_id || '',
                   who: s.who || '', created: new Date().toISOString(), revoked: '' };
      appendObj('Shares', sh);
      return sh;
    });
  },

  revokeShare: function (p) {
    return withLock(function () { return updateRow('Shares', p.id, { revoked: new Date().toISOString() }); });
  },

  /** Keep something from the review inbox: it becomes a place (or an idea for a non-Maps link) on the trip. */
  keepInbox: function (p) {
    return withLock(function () {
      const row = findRow('Inbox', p.id);
      if (!row) throw new Error('Not found: ' + p.id);
      const b = row.obj;
      if (b.item_id && findRow('Items', b.item_id)) return { inbox: b, item: findRow('Items', b.item_id).obj };
      const share = findRow('Shares', b.share_id);
      const who = share && share.obj.who !== 'Me' ? share.obj.who : '';
      const now = new Date().toISOString();
      const item = {
        id: p.item_id || newId('it'), trip_id: b.trip_id, kind: b.kind === 'place' ? 'place' : 'idea',
        category: b.category, title: b.title || b.text || 'Untitled', city: b.city, address: b.address,
        lat: b.lat, lng: b.lng, place_id: b.place_id, maps_url: b.maps_url, website: b.website, types: b.types, hours: b.hours,
        status: 'open', source: b.text,
        notes: [b.kind === 'link' && b.note ? b.note : '', who ? 'From ' + who + (b.kind !== 'link' && b.note ? ': ' + b.note : '') : b.note].filter(String).join('\n\n'),
        created: now, updated: now,
      };
      appendObj('Items', item);
      const inbox = updateRow('Inbox', b.id, { status: 'kept', item_id: item.id, updated: now });
      return { inbox: inbox, item: item };
    });
  },

  dismissInbox: function (p) {
    return withLock(function () { return updateRow('Inbox', p.id, { status: 'dismissed', updated: new Date().toISOString() }); });
  },
};

/* ---------------------------------------------------------------
 * Review links (a chapter shared with someone)
 * ------------------------------------------------------------- */
function shareByToken(token) {
  if (!hasTab('Shares') || !token || String(token).length < 16) return null;
  return readTable('Shares').filter(function (s) { return s.token === String(token) && !s.revoked; })[0] || null;
}

function isPhoneKey(sh) { return sh.chapter_id === 'phone'; }

/** The words on a screenshot (read on the phone) handed in by the "Reel to Hub" shortcut. They wait in the Inbox as 'reading'
    until Claude's scheduled check works out which places they name. Returns the sentence the notification shows. */
function phoneDrop(p, sh) {
  const text = String(p.text || '').trim().slice(0, 8000);
  if (text.replace(/\s/g, '').length < 4) throw new Error('No words came through from that screenshot. Got: ' + receivedSummary({ text: p.text || '' }));
  const tripId = currentOrNextTripId();
  return withLock(function () {
    const waiting = readTable('Inbox').filter(function (b) { return b.share_id === sh.id && b.status === 'reading'; });
    if (waiting.some(function (b) { return b.text === text; })) return 'Already sent. Claude will read it at the next check.';
    if (waiting.length >= 100) throw new Error('There are already 100 screenshots waiting to be read.');
    const now = new Date().toISOString();
    appendObj('Inbox', { id: newId('ib'), share_id: sh.id, trip_id: tripId, kind: 'shot', text: text, status: 'reading', created: now, updated: now });
    return 'Sent to Travel Hub. Claude will find the places at the next check.';
  });
}

/** A place shared from Google Maps by the "Map to Hub" shortcut. It goes straight to the Inbox of the current or next trip,
    the same way as a link from a review link. Returns the sentence the notification shows. */
function phonePlace(p, sh) {
  const text = String(p.text || '').trim().slice(0, 2000);
  const url = (text.match(/https?:\/\/[^\s<>"]+/) || [])[0];
  if (!url || !isMapsUrl(url)) throw new Error('That wasn’t a Google Maps link, so nothing was sent. In Google Maps, open a place, then tap Share.');
  const r = resolveText(text);
  if (!r.place_id && (r.title === 'Saved place' || r.lat == null)) throw new Error('Couldn’t tell which place that is, so nothing was sent. Open one place in Google Maps (not a list), then tap Share.');
  const id = newId('ib');
  const row = reviewSuggest({ id: id, text: text }, Object.assign({}, sh, { trip_id: currentOrNextTripId() }), r);
  if (row.id !== id) return 'You already sent ' + (row.title || 'that one') + '.';
  return row.status === 'boost' ? row.title + ' is already saved. Added your +1.' : 'Sent ' + row.title + ' to Travel Hub.';
}

const isStayItem = function (i) { return i.kind === 'fixed' && /^(stay|hotel|lodging|airbnb|hostel)$/i.test(i.category || ''); };
const foldText = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim(); };

/** The trip's stays with a night inside the chapter (checking in on its last day doesn't count: that's the next leg). */
function chapterStays(items, ch) {
  return items.filter(function (i) {
    if (!isStayItem(i) || i.parent_id || !i.day) return false;
    const out = i.end_day || i.day;
    if (ch.start && ch.end && ch.start === ch.end) return i.day <= ch.end && out >= ch.start;
    return (!ch.end || i.day < ch.end) && (!ch.start || out > ch.start);
  });
}

/** Is an item part of a chapter? Dated things by date; undated places near where you stay then; undated notes and ideas always. */
function inChapter(i, ch, byId, stays) {
  if (i.parent_id && byId[i.parent_id]) return inChapter(byId[i.parent_id], ch, byId, stays);
  if (i.day) return (!ch.end || i.day <= ch.end) && (!ch.start || (i.end_day || i.day) >= ch.start);
  const r = (Number(ch.radius_km) || 25) * 1000;
  const lat = Number(i.lat), lng = Number(i.lng);
  const withCoords = stays.filter(function (s) { return s.lat !== '' && s.lng !== '' && !isNaN(Number(s.lat)); });
  if (i.lat !== '' && i.lng !== '' && !isNaN(lat) && !isNaN(lng) && withCoords.length) {
    return withCoords.some(function (s) { return metersBetween(lat, lng, Number(s.lat), Number(s.lng)) <= r; });
  }
  if (i.city) {
    const cities = stays.map(function (s) { return foldText(s.city); }).filter(String);
    return !cities.length || cities.indexOf(foldText(i.city)) !== -1;
  }
  return true;
}

/** Only what's meant for both of you: Claude's notes, never yours. */
function sharedNote(i) {
  const n = String(i.notes || '');
  if (i.source === 'claude') return n.split(/\n\s*\n/)[0].trim();
  if (/^from:/.test(i.source || '')) return n.trim();   // their own idea: they wrote it
  const m = n.match(/(?:^|\n)Claude:\s*([\s\S]*)$/);
  return m ? m[1].trim() : '';
}

function reviewScope(sh) {
  const trip = readTable('Trips').filter(function (t) { return t.id === sh.trip_id; })[0];
  if (!trip) throw new Error('This trip is no longer there');
  const chapter = sh.chapter_id && hasTab('Chapters') ? readTable('Chapters').filter(function (c) { return c.id === sh.chapter_id; })[0] : null;
  const ch = chapter || { name: trip.name, start: trip.start, end: trip.end, radius_km: '' };
  const all = readTable('Items').filter(function (i) { return i.trip_id === trip.id; });
  const byId = {}; all.forEach(function (i) { byId[i.id] = i; });
  const stays = chapterStays(all, ch);
  const items = all.filter(function (i) {
    if (!inChapter(i, ch, byId, stays)) return false;
    // Claude's suggestions under your ideas stay yours until you keep them; under their own asks they're shared
    if (i.parent_id && byId[i.parent_id] && byId[i.parent_id].kind === 'idea') return /^from:/.test(byId[i.parent_id].source || '');
    return true;
  });
  return { trip: trip, ch: ch, items: items, byId: byId, stays: stays };
}

function reviewPayload(sh) {
  const S = reviewScope(sh);
  const keep = ['id', 'kind', 'category', 'title', 'city', 'address', 'lat', 'lng', 'place_id', 'maps_url', 'website', 'hours',
                'day', 'end_day', 'start_time', 'end_time', 'priority', 'parent_id', 'seq', 'status', 'from_code', 'to_code', 'types',
                'summary', 'blurb'];
  const items = S.items.map(function (i) {
    const o = {}; keep.forEach(function (k) { o[k] = i[k]; });
    o.note = sharedNote(i);
    o.mine = /^from:/.test(i.source || '');
    return o;
  });
  const reactions = {};
  if (hasTab('Reactions')) readTable('Reactions').forEach(function (r) { if (r.share_id === sh.id) reactions[r.item_id] = r.answer; });
  const added = hasTab('Inbox') ? readTable('Inbox').filter(function (b) { return b.share_id === sh.id; }).map(function (b) {
    const it = b.item_id ? S.byId[b.item_id] : null;
    return { id: b.id, kind: b.kind, title: b.title, text: b.text, status: b.status, item_id: b.item_id, created: b.created,
             answered: it && it.kind === 'idea' ? it.status === 'answered' : false,
             reply: it && it.kind === 'idea' ? sharedNote(it).replace(/^[\s\S]*?(?:^|\n)Claude:\s*/, '') : '' };
  }) : [];
  return {
    who: sh.who, trip: { name: S.trip.name, timezone: S.trip.timezone },
    chapter: { name: S.ch.name, start: S.ch.start || S.trip.start, end: S.ch.end || S.trip.end },
    items: items, reactions: reactions, added: added,
  };
}

function reviewReact(p, sh) {
  const answer = String(p.answer || '');
  if (['plan', 'nearby', 'pass', 'later', ''].indexOf(answer) === -1) throw new Error('Unknown answer');
  const S = reviewScope(sh);
  if (!S.items.some(function (i) { return i.id === p.item_id; })) throw new Error('That isn’t part of this link');
  return withLock(function () {
    const now = new Date().toISOString();
    const cur = readTable('Reactions').filter(function (r) { return r.share_id === sh.id && r.item_id === p.item_id; })[0];
    if (cur) return updateRow('Reactions', cur.id, { answer: answer, updated: now });
    const row = { id: newId('re'), share_id: sh.id, item_id: String(p.item_id), answer: answer, created: now, updated: now };
    appendObj('Reactions', row);
    return row;
  });
}

/** A link or an idea from a review link. A place you already have counts as a boost; everything else waits in your inbox. */
function reviewSuggest(p, sh, got) {   // got = the Maps link already looked up
  const text = String(p.text || '').trim().slice(0, 2000);
  if (!text) throw new Error('Nothing to send');
  const id = /^ib_[a-z0-9]{6,20}$/.test(String(p.id || '')) ? String(p.id) : newId('ib');
  const prior = findRow('Inbox', id);
  if (prior) return prior.obj;   // sent twice from the phone's queue
  const now = new Date().toISOString();
  const url = (text.match(/https?:\/\/[^\s<>"]+/) || [])[0];
  const note = text.replace(/https?:\/\/\S+/g, '').trim();
  const row = { id: id, share_id: sh.id, trip_id: sh.trip_id, text: text, note: url ? note : '', status: 'new', created: now, updated: now };

  if (!url) {
    // An idea: it goes straight onto the trip with Ask Claude on, marked as theirs
    return withLock(function () {
      const idea = { id: newId('it'), trip_id: sh.trip_id, kind: 'idea', title: text, status: 'ask',
                     source: 'from:' + (sh.who || 'review'), notes: '', created: now, updated: now };
      appendObj('Items', idea);
      Object.assign(row, { kind: 'ask', title: text, status: 'asked', item_id: idea.id });
      appendObj('Inbox', row);
      return row;
    });
  }

  if (isMapsUrl(url)) {
    const r = got || resolveText(text);
    ['title', 'category', 'city', 'address', 'lat', 'lng', 'place_id', 'maps_url', 'website', 'types', 'hours']
      .forEach(function (k) { if (r[k] != null) row[k] = r[k]; });
    row.kind = 'place';
    if (r.title && note === r.title) row.note = '';
    return withLock(function () {
      const lat = Number(row.lat), lng = Number(row.lng);
      const twin = readTable('Items').filter(function (i) {
        if (i.trip_id !== sh.trip_id || i.parent_id) return false;
        if (row.place_id && i.place_id === row.place_id) return true;
        return row.lat !== undefined && row.lat !== '' && i.lat !== '' && !isNaN(lat) &&
          metersBetween(lat, lng, Number(i.lat), Number(i.lng)) < 40 && foldText(i.title).slice(0, 4) === foldText(row.title).slice(0, 4);
      })[0];
      const sent = readTable('Inbox').filter(function (b) {
        return b.share_id === sh.id && b.status !== 'dismissed' && ((row.place_id && b.place_id === row.place_id) || (twin && b.item_id === twin.id));
      })[0];
      if (sent) return sent;   // already sent this one
      if (twin) { row.status = 'boost'; row.item_id = twin.id; row.title = twin.title; }
      appendObj('Inbox', row);
      return row;
    });
  }

  const pv = linkPreview(url);
  Object.assign(row, { kind: 'link', title: pv.title || note || url.replace(/^https?:\/\/(www\.)?/, '').split(/[\/?#]/)[0],
                       website: url, image: pv.image || '', category: pv.site || '' });
  row.note = [note, pv.description].filter(String).join('\n\n').slice(0, 600);
  return withLock(function () { appendObj('Inbox', row); return row; });
}

/** Title, description and picture a page offers for link previews (Open Graph), else its <title>. */
function linkPreview(url) {
  const out = { title: '', description: '', image: '', site: '' };
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } });
    if (res.getResponseCode() >= 400) return out;
    const html = res.getContentText().slice(0, 300000);
    const metas = html.match(/<meta\b[^>]*>/gi) || [];
    const meta = function (names) {
      for (let k = 0; k < metas.length; k++) {
        const tag = metas[k];
        const nm = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
        if (nm && names.indexOf(nm.toLowerCase()) !== -1) {
          const c = tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i);
          if (c && c[1].trim()) return decodeEntities(c[1].trim());
        }
      }
      return '';
    };
    out.title = meta(['og:title', 'twitter:title']) || decodeEntities(((html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').trim());
    out.description = meta(['og:description', 'twitter:description', 'description']).slice(0, 400);
    out.image = meta(['og:image', 'twitter:image']);
    out.site = meta(['og:site_name']);
  } catch (e) {}
  return out;
}

function decodeEntities(s) {
  return String(s).replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); })
    .replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCharCode(parseInt(n, 16)); })
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

/* ---------------------------------------------------------------
 * Google Maps link → place
 * ------------------------------------------------------------- */
function resolveText(text) {
  text = String(text || '').trim();
  const urlMatch = text.match(/https?:\/\/[^\s<>"]+/);
  const lines = text.split(/\n/).map(function (s) { return s.trim(); }).filter(String);
  const nonUrl = lines.filter(function (l) { return !/^https?:\/\//.test(l); })
    .map(function (l) { return l.replace(/https?:\/\/\S+/g, '').trim(); }).filter(String);

  if (!urlMatch) return { kind: 'idea', title: text };

  const url = urlMatch[0];
  if (!isMapsUrl(url)) {
    // A blog post, menu, article… keep it as an idea with the link
    return { kind: 'idea', title: nonUrl[0] || url, website: url };
  }

  const full = expandUrl(url);
  const parsed = parseMapsUrl(full);
  const out = {
    kind: 'place',
    title: parsed.name || nonUrl[0] || parsed.query || 'Saved place',
    lat: parsed.lat, lng: parsed.lng,
    maps_url: url,
    expanded: full,
  };

  const key = PropertiesService.getScriptProperties().getProperty('PLACES_KEY');
  if (!key) return out;

  let place = null;
  try {
    if (parsed.placeId) place = placeDetails(parsed.placeId, key);
    if (!place) {
      const q = parsed.name || parsed.query || nonUrl.join(', ');
      if (q) place = textSearch(q, parsed.lat, parsed.lng, key);
    }
  } catch (err) {
    out.lookup_error = String(err.message || err);
  }
  return place ? Object.assign(out, fromPlace(place, url)) : out;
}

function isMapsUrl(u) {
  return /(^https?:\/\/)?(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs|(www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)/i.test(u);
}

function expandUrl(url) {
  let cur = url;
  for (let i = 0; i < 6; i++) {
    if (!/maps\.app\.goo\.gl|goo\.gl|g\.co/i.test(cur)) break;
    const res = UrlFetchApp.fetch(cur, { followRedirects: false, muteHttpExceptions: true });
    const h = res.getAllHeaders();
    let loc = h['Location'] || h['location'];
    if (Array.isArray(loc)) loc = loc[0];
    if (!loc) {
      // No redirect header: the address is in the page (a meta refresh, a link, or script)
      const body = res.getContentText().replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
      const m = body.match(/https?:\/\/(?:www\.)?(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)[^"'\s<>\\]*/);
      if (m) cur = m[0];
      break;
    }
    cur = /^\//.test(loc) ? cur.replace(/^(https?:\/\/[^\/]+).*$/, '$1') + loc : loc;
  }
  return cur;
}

function parseMapsUrl(u) {
  const r = {};
  let m;
  if ((m = u.match(/\/maps\/place\/([^\/@?]+)/))) r.name = safeDecode(m[1]);
  if ((m = u.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/))) { r.lat = +m[1]; r.lng = +m[2]; }
  else if ((m = u.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/))) { r.lat = +m[1]; r.lng = +m[2]; }
  const q = getParam(u, 'q') || getParam(u, 'query');
  if (q) {
    const cm = q.match(/^\s*(-?\d+\.\d+),\s*(-?\d+\.\d+)\s*$/);
    if (cm) { r.lat = +cm[1]; r.lng = +cm[2]; } else r.query = q;
  }
  const pid = getParam(u, 'query_place_id') || getParam(u, 'place_id');
  if (pid) r.placeId = pid;
  return r;
}

function getParam(u, k) {
  const m = u.match(new RegExp('[?&]' + k + '=([^&#]+)'));
  return m ? safeDecode(m[1]) : '';
}

function safeDecode(s) {
  try { return decodeURIComponent(String(s).replace(/\+/g, ' ')); } catch (e) { return String(s).replace(/\+/g, ' '); }
}

/* ---------------------------------------------------------------
 * Airports: code (e.g. KEF) → name + location, looked up once
 * ------------------------------------------------------------- */
function fillAirports(o, patch, before) {
  ['from', 'to'].forEach(function (side) {
    const code = String(o[side + '_code'] || '').trim().toUpperCase();
    patch[side + '_code'] = code;
    if (!code) { patch[side + '_name'] = ''; patch[side + '_lat'] = ''; patch[side + '_lng'] = ''; return; }
    if (before && before[side + '_code'] === code && before[side + '_lat'] !== '') return;
    const a = airportLookup(code);
    if (a) { patch[side + '_name'] = a.name; patch[side + '_lat'] = a.lat; patch[side + '_lng'] = a.lng; }
  });
}

function airportLookup(code) {
  const props = PropertiesService.getScriptProperties();
  const cached = props.getProperty('AP_' + code);
  if (cached) return JSON.parse(cached);
  const key = props.getProperty('PLACES_KEY');
  if (!key) return null;
  try {
    const res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ textQuery: code + ' airport', includedType: 'airport', pageSize: 1 }),
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.displayName,places.location' },
      muteHttpExceptions: true,
    });
    const pl = (JSON.parse(res.getContentText()).places || [])[0];
    if (!pl || !pl.location) return null;
    const a = { name: (pl.displayName && pl.displayName.text) || code, lat: pl.location.latitude, lng: pl.location.longitude };
    props.setProperty('AP_' + code, JSON.stringify(a));
    return a;
  } catch (e) { return null; }
}

/** Run from the editor to check airport lookups. */
function testAirport() { Logger.log(JSON.stringify(airportLookup('KEF'))); }

function textSearch(query, lat, lng, key) {
  const body = { textQuery: query, pageSize: 1 };
  if (lat != null && lng != null) {
    body.locationBias = { circle: { center: { latitude: lat, longitude: lng }, radius: 500 } };
  }
  const res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    headers: {
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': PLACE_FIELDS.map(function (f) { return 'places.' + f; }).join(','),
    },
    muteHttpExceptions: true,
  });
  const j = JSON.parse(res.getContentText());
  if (j.error) throw new Error('Places: ' + j.error.message);
  return (j.places || [])[0] || null;
}

/** Name a spot by its street, else its neighbourhood, else the town. Google's own reverse geocoder first
    (built into Apps Script, no key), then OpenStreetMap. Null if both fail. */
function spotName(lat, lng) {
  try {
    const g = Maps.newGeocoder().setLanguage('en').reverseGeocode(+lat, +lng);
    if (g && g.status === 'OK' && g.results && g.results.length) {
      const pick = function (types) {
        for (let r = 0; r < g.results.length; r++) {
          const c = (g.results[r].address_components || []).filter(function (x) {
            return types.some(function (t) { return x.types.indexOf(t) >= 0; });
          })[0];
          if (c) return c.long_name;
        }
        return '';
      };
      const city = pick(['locality', 'postal_town', 'administrative_area_level_3']);
      const title = pick(['route']) || pick(['neighborhood']) || pick(['sublocality', 'sublocality_level_1']) || city;
      if (title) return { title: title, city: city };
    }
  } catch (e) {}
  try {
    const res = UrlFetchApp.fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=en&lat=' +
      (+lat).toFixed(5) + '&lon=' + (+lng).toFixed(5), { muteHttpExceptions: true, headers: { 'User-Agent': 'TravelHub/1.0 (personal trip log)' } });
    if (res.getResponseCode() !== 200) return null;
    const a = JSON.parse(res.getContentText()).address || {};
    const city = a.city || a.town || a.village || a.municipality || '';
    const title = a.road || a.pedestrian || a.footway || a.path || a.square || a.neighbourhood || a.quarter || a.suburb || city;
    return title ? { title: title, city: city } : null;
  } catch (e) { return null; }
}

/** Run this once from the editor to check spot naming: it logs what a tap at (lat, lng) would be called. */
function testSpotName() {
  Logger.log(JSON.stringify(spotName(38.2376, -85.5503)));
}

function placesNearby(lat, lng, radius, key, stations) {
  const res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places:searchNearby', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(Object.assign({
      locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius: radius } },
      maxResultCount: 8, rankPreference: 'DISTANCE',
    }, stations ? { includedTypes: ['train_station', 'subway_station', 'light_rail_station'] }
      : { excludedTypes: ['parking', 'atm', 'bus_stop'] })),   // Nearby Search only accepts Table A types (no route / street_address)
    headers: {
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': ['id', 'displayName', 'formattedAddress', 'location', 'primaryTypeDisplayName', 'googleMapsUri', 'addressComponents']
        .map(function (f) { return 'places.' + f; }).join(','),
    },
    muteHttpExceptions: true,
  });
  const j = JSON.parse(res.getContentText());
  if (j.error) throw new Error('Places: ' + j.error.message);
  return (j.places || []).map(function (pl) {
    const f = fromPlace(pl, '');
    return { place_id: f.place_id, title: f.title || 'Unnamed place', category: f.category, address: f.address, city: f.city,
             lat: f.lat, lng: f.lng, maps_url: f.maps_url, dist: Math.round(metersBetween(lat, lng, f.lat, f.lng)) };
  });
}

function num(v) {
  if (v === undefined || v === null || v === '') return '';
  const n = parseFloat(String(v).replace(',', '.'));
  return isFinite(n) ? n : '';
}
/** "23:05" → "11:05pm" (as the app writes times). */
function quickClock(t) {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return String(t || '');
  const h = +m[1], mm = +m[2];
  return ((h % 12) || 12) + (mm ? ':' + m[2] : '') + (h < 12 ? 'am' : 'pm');
}
function shiftDay(ymd, n) {
  const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}
function testNearby() { Logger.log(JSON.stringify(ACTIONS.nearby({ lat: 64.1471, lng: -21.9359 }), null, 2)); }

function placeDetails(placeId, key) {
  const res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places/' + encodeURIComponent(placeId), {
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': PLACE_FIELDS.join(',') },
    muteHttpExceptions: true,
  });
  const j = JSON.parse(res.getContentText());
  return j.error ? null : j;
}

function fromPlace(pl, originalUrl) {
  const comp = function (types) {
    const c = (pl.addressComponents || []).filter(function (a) {
      return (a.types || []).some(function (t) { return types.indexOf(t) !== -1; });
    })[0];
    return c ? (c.longText || '') : '';
  };
  const oh = pl.regularOpeningHours;
  return {
    title: (pl.displayName && pl.displayName.text) || undefined,
    place_id: pl.id || '',
    address: pl.formattedAddress || '',
    lat: pl.location ? pl.location.latitude : undefined,
    lng: pl.location ? pl.location.longitude : undefined,
    maps_url: pl.googleMapsUri || originalUrl,
    website: pl.websiteUri || '',
    category: (pl.primaryTypeDisplayName && pl.primaryTypeDisplayName.text) || '',
    city: comp(['locality', 'postal_town']) || comp(['administrative_area_level_2']),
    region: comp(['administrative_area_level_1']),
    country: comp(['country']),
    types: (pl.types || []).filter(function (t) { return t !== 'point_of_interest' && t !== 'establishment'; }).join(','),
    hours: oh ? JSON.stringify({ weekday: oh.weekdayDescriptions || [], periods: oh.periods || [],
                                 utcOffset: pl.utcOffsetMinutes }) : '',
  };
}

/* ---------------------------------------------------------------
 * Routing + distance
 * ------------------------------------------------------------- */
function routeKey(leg) {
  const f = function (n) { return Number(n).toFixed(5); };
  return f(leg.from[0]) + ',' + f(leg.from[1]) + '>' + f(leg.to[0]) + ',' + f(leg.to[1]) + '|' + (leg.mode || 'walk');
}

function computeRoute(leg, key) {
  const body = {
    origin: { location: { latLng: { latitude: +leg.from[0], longitude: +leg.from[1] } } },
    destination: { location: { latLng: { latitude: +leg.to[0], longitude: +leg.to[1] } } },
    travelMode: ROUTE_MODES[leg.mode] || 'WALK',
  };
  const res = UrlFetchApp.fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    headers: {
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'routes.polyline.encodedPolyline,routes.duration,routes.distanceMeters',
    },
    muteHttpExceptions: true,
  });
  const j = JSON.parse(res.getContentText() || '{}');
  if (j.error) throw new Error('Routes: ' + j.error.message);
  const r = (j.routes || [])[0];
  if (!r || !r.polyline) return null;
  return { polyline: r.polyline.encodedPolyline, duration: r.duration || '', distance: String(r.distanceMeters || '') };
}

/** Run from the editor to check the Routes API is enabled on your key. */
function testRoutes() {
  const key = PropertiesService.getScriptProperties().getProperty('PLACES_KEY');
  const r = computeRoute({ from: [64.1503, -21.9325], to: [64.1417, -21.9266], mode: 'walk' }, key);
  Logger.log(r ? 'Routes OK — ' + r.distance + ' m, ' + r.duration : 'No route returned');
}

function metersBetween(lat1, lng1, lat2, lng2) {
  const R = 6371000, toRad = function (d) { return d * Math.PI / 180; };
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/* ---------------------------------------------------------------
 * Sheet helpers
 * ------------------------------------------------------------- */
function hasTab(name) { return !!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

/** Drive: Travel Hub / <trip name>, made on first use and remembered in Script Properties. */
function tripFolder(tripId) {
  const props = PropertiesService.getScriptProperties();
  const get = function (key, make) {
    const fid = props.getProperty(key);
    if (fid) { try { const f = DriveApp.getFolderById(fid); if (!f.isTrashed()) return f; } catch (e) {} }
    const f = make(); props.setProperty(key, f.getId()); return f;
  };
  const root = get('FOLDER_root', function () { return DriveApp.createFolder('Travel Hub'); });
  if (!tripId) return root;
  const trip = readTable('Trips').filter(function (t) { return t.id === tripId; })[0];
  return get('FOLDER_' + tripId, function () { return root.createFolder((trip && trip.name) || tripId); });
}

function trashFile(fileId) {
  if (!fileId) return;
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {}
}

/** Run once from the editor after pasting: asks for Drive permission and makes the Travel Hub folder. */
function testDrive() { Logger.log('Travel Hub folder: ' + tripFolder('').getUrl()); }

function sheet(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('Missing tab "' + name + '" — run setup()');
  return sh;
}

function headersOf(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
}

function norm(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return v === null || v === undefined ? '' : String(v);
}

function readTable(name) {
  const sh = sheet(name);
  if (sh.getLastRow() < 2) return [];
  const values = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  const hdr = values.shift().map(String);
  return values
    .filter(function (r) { return r.some(function (c) { return c !== ''; }); })
    .map(function (r) {
      const o = {};
      hdr.forEach(function (h, i) { if (h) o[h] = norm(r[i]); });
      return o;
    });
}

function appendObj(name, obj) {
  const sh = sheet(name);
  const hdr = headersOf(sh);
  const row = hdr.map(function (h) { return obj[h] !== undefined && obj[h] !== null ? String(obj[h]) : ''; });
  const r = sh.getLastRow() + 1;
  const range = sh.getRange(r, 1, 1, hdr.length);
  range.setNumberFormat('@');
  range.setValues([row]);
}

function findRow(name, id) {
  if (!id) return null;
  const sh = sheet(name);
  if (sh.getLastRow() < 2) return null;
  const hdr = headersOf(sh);
  const idCol = hdr.indexOf('id');
  const ids = sh.getRange(2, idCol + 1, sh.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) {
      const rowNum = i + 2;
      const vals = sh.getRange(rowNum, 1, 1, hdr.length).getValues()[0];
      const obj = {};
      hdr.forEach(function (h, k) { if (h) obj[h] = norm(vals[k]); });
      return { sh: sh, hdr: hdr, rowNum: rowNum, obj: obj };
    }
  }
  return null;
}

function updateRow(name, id, patch) {
  const f = findRow(name, id);
  if (!f) throw new Error('Not found: ' + id);
  const obj = Object.assign({}, f.obj);
  Object.keys(patch).forEach(function (k) { if (k !== 'id' && f.hdr.indexOf(k) !== -1) obj[k] = patch[k]; });
  const row = f.hdr.map(function (h) { return obj[h] !== undefined && obj[h] !== null ? String(obj[h]) : ''; });
  f.sh.getRange(f.rowNum, 1, 1, f.hdr.length).setValues([row]);
  return obj;
}

function deleteRow(name, id) {
  const f = findRow(name, id);
  if (f) f.sh.deleteRow(f.rowNum);
}

function parsePatch(x) {
  if (!x) return {};
  if (typeof x === 'string') { try { return JSON.parse(x); } catch (e) { return {}; } }
  return x;
}

function newId(prefix) {
  return prefix + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
}

let LOCK_HELD = false;
function withLock(fn) {
  if (LOCK_HELD) return fn();   // already inside a locked step (e.g. here → addLog)
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  LOCK_HELD = true;
  try { return fn(); } finally { LOCK_HELD = false; lock.releaseLock(); }
}

/* ---------------------------------------------------------------
 * Recorded walks (.gpx). The same reading and simplifying as the
 * app's, so a walk sent either way comes out the same (and the same id).
 * ------------------------------------------------------------- */
/** The GPX file's text, however the shortcut sent it: as text (gpx), or Base64 (gpx64, or gpx with no "<" in it).
    Base64 is the sturdier way from Shortcuts: Base64 Encode reads the file's own bytes. */
function gpxText(p) {
  // zipped first (Shortcuts: Make Archive → Base64 Encode): a GPX file shrinks about ten times, so long walks send fast
  if (p.gpxzip) {
    const bytes = Utilities.base64Decode(String(p.gpxzip).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/'));
    const zipped = Utilities.newBlob(bytes, 'application/zip', 'walk.zip');
    let files = [];
    try { files = Utilities.unzip(zipped); } catch (e) {
      try { files = [Utilities.ungzip(Utilities.newBlob(bytes, 'application/x-gzip', 'walk.gz'))]; } catch (e2) { throw new Error('Couldn\'t open the zipped walk'); }
    }
    const f = files.filter(function (b) { return /\.gpx$/i.test(b.getName() || ''); })[0] || files[0];
    return f ? f.getDataAsString('UTF-8').replace(/^\uFEFF/, '') : '';
  }
  let s = String(p.gpx64 || p.gpx || '');
  if (p.gpx64 || (s.indexOf('<') === -1 && /^[A-Za-z0-9+\/=_\-\s]{40,}$/.test(s))) {
    const clean = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    try { s = Utilities.newBlob(Utilities.base64Decode(clean)).getDataAsString('UTF-8'); } catch (e) { /* not Base64 after all */ }
  }
  return s.replace(/^\uFEFF/, '');
}

/** Every <trkpt> in a GPX file: {lat, lng, t (ms or null), ele (m or null)}, in file order. */
function gpxPoints(text) {
  const out = [];
  const re = /<(?:\w+:)?trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?trkpt>)/g;
  let m;
  while ((m = re.exec(text))) {
    const attrs = m[1] || '', body = m[2] || '';
    const la = attrs.match(/\blat\s*=\s*["']\s*(-?[\d.]+)/), lo = attrs.match(/\blon\s*=\s*["']\s*(-?[\d.]+)/);
    if (!la || !lo) continue;
    const tm = body.match(/<(?:\w+:)?time>\s*([^<\s]+)/), el = body.match(/<(?:\w+:)?ele>\s*(-?[\d.]+)/);
    const t = tm ? Date.parse(tm[1]) : NaN;
    const lat = +la[1], lng = +lo[1];
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) continue;
    out.push({ lat: lat, lng: lng, t: isFinite(t) ? t : null, ele: el ? +el[1] : null });
  }
  return out;
}

/** A walk's numbers and its simplified path. GPS wobbles a few metres while you stand still, so points closer than
    6 m to the last one kept are skipped before measuring; moving time counts only walking-ish speeds with no long gap. */
function distM(a, b) { return metersBetween(a.lat, a.lng, b.lat, b.lng); }
function trackSummaries(raw) {
  raw = dropGlitches(raw);
  // the id comes from the file as recorded, so the same file always gets the same id (and a re-send updates it);
  // a recording that splits into several walks gives each one this id plus its own start time
  const timed0 = raw.filter(function (q) { return q.t != null; }), first = raw[0];
  const baseId = 'tk_' + [timed0.length ? timed0[0].t : 0, raw.length, Math.round(Math.abs(first.lat) * 1e4), Math.round(Math.abs(first.lng) * 1e4)].map(function (x) { return x.toString(36); }).join('');
  const rows = walkPieces(collapseStays(dropSpikes(raw)));
  if (rows.length === 1) rows[0].id = baseId;
  else rows.forEach(function (r, k) { r.id = baseId + '_' + (r.start ? Math.round(Date.parse(r.start) / 1000).toString(36) : String(k)); });
  return rows;
}
/** Cleaned points → the walks and rides in them. */
function walkPieces(all) {
  // a recording left running splits where you stayed put for 45+ minutes, or the GPS went quiet for 30+ minutes
  const SPLIT_STAY = 45 * 60000, SPLIT_GAP = 30 * 60000;
  const parts = [];
  let cur = [];
  for (let k = 0; k < all.length; k++) {
    const q = all[k], nx = all[k + 1];
    if (q.stay && nx && nx.stay && q.lat === nx.lat && q.lng === nx.lng && q.t != null && nx.t != null && nx.t - q.t >= SPLIT_STAY) {
      cur.push(q); parts.push(cur); cur = [nx]; k++; continue;
    }
    cur.push(q);
    if (nx && q.t != null && nx.t != null && nx.t - q.t >= SPLIT_GAP && !longRide(q, nx)) { parts.push(cur); cur = []; }
  }
  if (cur.length) parts.push(cur);
  // trains, buses and cars are cut out as rides of their own; pieces under 150 m (only the house) aren't walks
  let rows = [];
  parts.forEach(function (part) {
    cutRides(part).forEach(function (x) {
      const r = walkSummary(x.pts, x.ride);
      if (r && +r.distance_m >= 150) rows.push(r);
    });
  });
  if (!rows.length) rows = [walkSummary(all)].filter(Boolean);
  return rows;
}

/** The GPS went quiet for a while (a tunnel, the phone asleep) but you came out far away at a train's or bus's pace: still riding. */
function longRide(a, b) {
  const s = (b.t - a.t) / 1000, v = s > 0 ? distM(a, b) / s : 0;
  return s < 3 * 3600 && v >= 4.5 && v <= 100;
}

/** Trains, buses and cars in a recording aren't walking. Finds the stretches that go faster than anyone walks (averaged over
    about 40 seconds, so one jumpy point doesn't count) and cuts there: [{pts, ride}], in order, each starting where the last ended.
    A stop shorter than 5 minutes (a red light, a station) stays part of the ride. */
function cutRides(pts) {
  const FAST = 4.5, TOP = 6, SPAN = 40000, REST = 5 * 60000, n = pts.length;
  const v = [];
  for (let k = 0; k + 1 < n; k++) {
    const a = pts[k], b = pts[k + 1];
    if (a.t == null || b.t == null || b.t <= a.t || (a.stay && b.stay && a.lat === b.lat && a.lng === b.lng)) { v.push(0); continue; }
    let i = k, j = k + 1;
    while (pts[j].t - pts[i].t < SPAN) {
      const back = i > 0 && !pts[i].stay && pts[i - 1].t != null && pts[i].t - pts[i - 1].t < 60000;
      const on = j + 1 < n && !pts[j].stay && pts[j + 1].t != null && pts[j + 1].t - pts[j].t < 60000;
      if (!back && !on) break;
      if (back) i--;
      if (on) j++;
    }
    const s = (pts[j].t - pts[i].t) / 1000;
    v.push(s >= 10 ? distM(pts[i], pts[j]) / s : 0);
  }
  const runs = [];
  for (let k = 0; k < v.length; k++) {
    if (v[k] < FAST) continue;
    const last = runs[runs.length - 1];
    if (last && pts[k].t - pts[last.b].t < REST) last.b = k + 1;
    else runs.push({ a: k, b: k + 1 });
  }
  const out = []; let from = 0;
  runs.forEach(function (r) {
    let m = 0, top = 0;
    for (let k = r.a; k < r.b; k++) { m += distM(pts[k], pts[k + 1]); top = Math.max(top, v[k]); }
    if (top < TOP || m < 600 || pts[r.b].t - pts[r.a].t < 90000) return;   // a jog, or the GPS settling
    if (r.a > from) out.push({ pts: pts.slice(from, r.a + 1), ride: false });
    // faster than 120 km/h for a while is a train; slower could be a train, a bus or a car (you say which in the Log)
    out.push({ pts: pts.slice(r.a, r.b + 1), ride: top >= 33 ? 'train' : 'ride' });
    from = r.b;
  });
  if (from < n - 1) out.push({ pts: pts.slice(from), ride: false });
  return out;
}

/** One walk's (or ride's) numbers and simplified path, from points already cleaned (spikes gone, stays collapsed). */
function walkSummary(pts, ride) {
  if (!pts || pts.length < 2) return null;
  // staying put before you leave or after you're back isn't part of the walk
  while (pts.length > 2 && pts[0].stay && pts[1].stay && pts[0].lat === pts[1].lat && pts[0].lng === pts[1].lng) pts = pts.slice(1);
  while (pts.length > 2 && pts[pts.length - 1].stay && pts[pts.length - 2].stay && pts[pts.length - 1].lat === pts[pts.length - 2].lat) pts = pts.slice(0, -1);
  const timed = pts.filter(function (q) { return q.t != null; });
  const kept = [];
  pts.forEach(function (q) { const last = kept[kept.length - 1]; if (!last || distM(last, q) >= 6) kept.push(q); });
  const end = pts[pts.length - 1];
  if (kept[kept.length - 1] !== end) kept.push(end);
  let dist = 0, moving = 0;
  for (let k = 1; k < kept.length; k++) {
    const a = kept[k - 1], b = kept[k], d = distM(a, b);
    dist += d;
    if (a.t != null && b.t != null) { const dt = (b.t - a.t) / 1000; if (dt > 0 && d / dt >= 0.3 && (ride || (dt <= 300 && d / dt <= 7))) moving += dt; }
  }
  // climb: rises of 5 m or more while moving (phone GPS height wobbles a lot; smaller rises are mostly that)
  // (heights are averaged over about 20 points first, so the wobble cancels out and real hills remain)
  const eles = pts.filter(function (q) { return !q.stay && q.ele != null && isFinite(q.ele); }).map(function (q) { return q.ele; });
  let climb = 0, ref = null;
  eles.forEach(function (e, k) {
    const lo = Math.max(0, k - 10), hi = Math.min(eles.length, k + 11);
    let sum = 0; for (let j = lo; j < hi; j++) sum += eles[j];
    const v = sum / (hi - lo);
    if (ref == null) { ref = v; return; }
    if (v - ref >= 5) { climb += v - ref; ref = v; } else if (ref - v >= 5) ref = v;
  });
  let tol = 2.5, path = simplifyPath(kept, tol);
  while (path.length > 600) { tol *= 1.6; path = simplifyPath(kept, tol); }
  const t0 = timed.length ? timed[0].t : null, t1 = timed.length ? timed[timed.length - 1].t : null;
  // the pauses along the way (each kept as two points at the same spot): [lat, lng, from, to] with times in epoch seconds
  const stays = [];
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k], b = pts[k + 1];
    if (a.stay && b.stay && a.lat === b.lat && a.lng === b.lng && a.t != null && b.t != null) {
      stays.push([Math.round(a.lat * 1e5) / 1e5, Math.round(a.lng * 1e5) / 1e5, Math.round(a.t / 1000), Math.round(b.t / 1000)]);
      k++;
    }
  }
  return {
    start: t0 != null ? new Date(t0).toISOString() : '', end: t1 != null ? new Date(t1).toISOString() : '',
    distance_m: String(Math.round(dist)), duration_min: t0 != null ? String(Math.round((t1 - t0) / 60000)) : '',
    moving_min: t0 != null ? String(Math.round(moving / 60)) : '', climb_m: ride ? '0' : String(Math.round(climb)),
    points: String(path.length), polyline: encodePolyline(path), stays: JSON.stringify(stays),
    kind: ride || '',
  };
}

/** A rough fix (wifi or cell towers, phone asleep indoors) throws a point or a few hundreds of metres off, then snaps back.
    Up to 6 points that are all 150+ m from where the track was just before and just after, when those two are within 60 m
    of each other and it all happens within 10 minutes, are dropped. A real walk out and back that far takes many more points. */
function dropSpikes(raw) {
  let pts = raw.slice();
  for (let pass = 0; pass < 3; pass++) {
    const out = [];
    let i = 0, changed = false;
    while (i < pts.length) {
      const a = pts[i];
      out.push(a);
      let jumped = 0;
      for (let k = 2; k <= 7 && i + k < pts.length; k++) {
        const c = pts[i + k];
        if (a.t != null && c.t != null && c.t - a.t > 10 * 60000) break;
        if (distM(a, c) > 60) continue;
        let away = true;
        for (let j = i + 1; j < i + k; j++) if (distM(a, pts[j]) < 150 || distM(c, pts[j]) < 150) { away = false; break; }
        if (away) { jumped = k; break; }
      }
      if (jumped) { i += jumped; changed = true; } else i++;
    }
    pts = out;
    if (!changed) break;
  }
  return pts.length >= 2 ? pts : raw;
}

/** Staying put: a run of points that stays within 50 m of its own middle for 4 minutes or more (40 points with no times)
    becomes two points at that middle, one when you got there and one when you left. Walking leaves 50 m in under a minute. */
function collapseStays(pts) {
  const R = 50, MIN_MS = 4 * 60000, MIN_N = 40, out = [];
  let i = 0;
  while (i < pts.length) {
    let la = pts[i].lat, ln = pts[i].lng, n = 1, j = i;
    while (j + 1 < pts.length) {
      const q = pts[j + 1];
      if (distM({ lat: la, lng: ln }, q) > R) break;
      j++; n++; la += (q.lat - la) / n; ln += (q.lng - ln) / n;
    }
    const a = pts[i], b = pts[j];
    const long = a.t != null && b.t != null ? b.t - a.t >= MIN_MS : j - i + 1 >= MIN_N;
    if (j > i && long) {
      // straight after another pause at the same spot (the GPS shifted a little): one longer pause, not two
      const last = out[out.length - 1], prev = out[out.length - 2];
      if (last && prev && last.stay && prev.stay && prev.lat === last.lat && prev.lng === last.lng && distM(last, { lat: la, lng: ln }) < R &&
          (a.t == null || last.t == null || a.t - last.t < 2 * 60000)) last.t = b.t;
      else out.push({ lat: la, lng: ln, t: a.t, ele: null, stay: true }, { lat: la, lng: ln, t: b.t, ele: null, stay: true });
      i = j + 1;
    } else { out.push(pts[i]); i++; }
  }
  return out;
}

/** GPS sometimes throws a point far away for a second (faster than 60 m/s, or a 200 m jump at the same instant). Those go;
    if 20 in a row would go, the phone really did move (a bus, a ferry), so it picks up from there. */
function dropGlitches(raw) {
  const out = []; let skipped = 0;
  raw.forEach(function (q) {
    const a = out[out.length - 1];
    if (a) {
      const d = metersBetween(a.lat, a.lng, q.lat, q.lng), dt = a.t != null && q.t != null ? (q.t - a.t) / 1000 : null;
      const bad = dt != null ? (dt > 0 ? d / dt > 60 : d > 200) : d > 3000;
      if (bad && skipped < 20) { skipped++; return; }
    }
    skipped = 0; out.push(q);
  });
  return out.length >= 2 ? out : raw;
}

/** Douglas–Peucker on metres (a flat projection is fine at walking scale). */
function simplifyPath(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const lat0 = pts[0].lat * Math.PI / 180, kx = 111320 * Math.cos(lat0), ky = 110540;
  const xy = pts.map(function (q) { return [q.lng * kx, q.lat * ky]; });
  const keep = new Array(pts.length); keep[0] = keep[pts.length - 1] = true;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const seg = stack.pop(), i = seg[0], j = seg[1];
    const ax = xy[i][0], ay = xy[i][1], dx = xy[j][0] - ax, dy = xy[j][1] - ay, L2 = dx * dx + dy * dy;
    let best = -1, bestD = 0;
    for (let k = i + 1; k < j; k++) {
      let u = L2 ? ((xy[k][0] - ax) * dx + (xy[k][1] - ay) * dy) / L2 : 0; u = Math.max(0, Math.min(1, u));
      const ex = xy[k][0] - (ax + u * dx), ey = xy[k][1] - (ay + u * dy), d = ex * ex + ey * ey;
      if (d > bestD) { bestD = d; best = k; }
    }
    if (best > 0 && bestD > tol * tol) { keep[best] = true; stack.push([i, best], [best, j]); }
  }
  return pts.filter(function (q, k) { return keep[k]; });
}

/** Google's encoded polyline (precision 5), the same format the Routes tab and the app use. */
function encodePolyline(pts) {
  let out = '', pLat = 0, pLng = 0;
  const enc = function (v) {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    return s + String.fromCharCode(v + 63);
  };
  pts.forEach(function (q) {
    const la = Math.round(q.lat * 1e5), ln = Math.round(q.lng * 1e5);
    out += enc(la - pLat) + enc(ln - pLng); pLat = la; pLng = ln;
  });
  return out;
}

/* ---- Google Maps Timeline (Dec 2026): the location-history.json that Google Maps exports. A third source: it only fills the time
   your own recordings don't cover, and its rows have ids starting tl_. Keep these functions identical in index.html and Code.gs. ---- */
/** The part of the file from a day on. The iPhone file holds years, oldest first, so only its end is read. */
function timelineSegs(text, fromDay) {
  if (/^\s*\[/.test(text)) {
    try {
      const re = /"startTime"\s*:\s*"(\d{4}-\d{2}-\d{2})/g;
      let m;
      while ((m = re.exec(text))) {
        if (m[1] < fromDay) continue;
        return JSON.parse('[' + text.slice(text.lastIndexOf('{', m.index), text.lastIndexOf(']')) + ']');
      }
      return [];
    } catch (e) { /* laid out differently: read all of it */ }
  }
  const all = JSON.parse(text);
  return Array.isArray(all) ? all : all.semanticSegments || [];
}
/** "geo:64.1,-21.9" (iPhone) or "64.1°, -21.9°" (Android) */
function timelineSpot(s) {
  const m = String(s || '').match(/(-?\d+(?:\.\d+)?)°?\s*,\s*(-?\d+(?:\.\d+)?)/);
  return m ? { lat: +m[1], lng: +m[2] } : null;
}
/** Walks and rides from Timeline between two moments (ms), leaving out every stretch in covered ([[from, to], …] ms). */
function timelineRows(segs, from, to, covered) {
  let pts = [];
  const acts = [];
  segs.forEach(function (s) {
    const a = Date.parse(s.startTime), b = Date.parse(s.endTime);
    if (!isFinite(a)) return;
    if (s.activity) acts.push({ a: a, b: b, type: String((s.activity.topCandidate || {}).type || '').toLowerCase().replace(/_/g, ' ') });
    (s.timelinePath || []).forEach(function (q) {
      const p = timelineSpot(q.point), t = q.time ? Date.parse(q.time) : a + (+q.durationMinutesOffsetFromStartTime || 0) * 60000;
      if (p && isFinite(t) && t >= from && t <= to) pts.push({ lat: p.lat, lng: p.lng, t: t, ele: null });
    });
  });
  pts.sort(function (x, y) { return x.t - y.t; });
  pts = pts.filter(function (q, k) { return !k || q.t > pts[k - 1].t; });
  const inside = function (list, t) { return list.some(function (c) { return t >= c[0] && t <= c[1]; }); };
  const flights = acts.filter(function (x) { return /fly/.test(x.type); }).map(function (x) { return [x.a, x.b]; });
  const out = (covered || []).concat(flights);
  // stretches with nothing taken out of the middle
  const runs = [];
  let cur = [];
  pts.forEach(function (q) {
    const last = cur[cur.length - 1];
    if (inside(out, q.t)) { if (cur.length) runs.push(cur); cur = []; return; }
    const cut = last && (out.some(function (c) { return c[0] > last.t && c[1] < q.t; }) || distM(last, q) / ((q.t - last.t) / 1000) > 110);
    if (cut) { runs.push(cur); cur = []; }
    cur.push(q);
  });
  if (cur.length) runs.push(cur);
  // what Google thinks a ride was, by the time they share
  const kindOf = function (r) {
    const a = Date.parse(r.start), b = Date.parse(r.end), sum = {};
    acts.forEach(function (x) {
      const k = /train|subway|tram/.test(x.type) ? 'train' : /bus/.test(x.type) ? 'bus' : /vehicle/.test(x.type) ? 'car' : '';
      const o = Math.min(b, x.b) - Math.max(a, x.a);
      if (k && o > 0) sum[k] = (sum[k] || 0) + o;
    });
    const best = Object.keys(sum).sort(function (x, y) { return sum[y] - sum[x]; })[0];
    return best && sum[best] >= (b - a) * 0.4 ? best : '';
  };
  const rows = [];
  runs.forEach(function (run) {
    if (run.length < 3) return;
    walkPieces(collapseStays(dropSpikes(run))).forEach(function (r) {
      // Timeline marks about a point a minute, so the small wobbles around a building stay out
      if (!r.start || +r.distance_m < 300 || +r.points < 3) return;
      // Google's own label decides (a fast coach isn't a train); with none, only a bullet train's pace says train by itself
      if (r.kind) r.kind = kindOf(r) || (+r.distance_m / Math.max(60, (Date.parse(r.end) - Date.parse(r.start)) / 1000) > 45 ? 'train' : 'ride');
      r.id = 'tl_' + Math.round(Date.parse(r.start) / 1000).toString(36);
      rows.push(r);
    });
  });
  return rows;
}
/** The time your own recordings cover on a trip: each recording from its first moment to its last, with 3 minutes either side. */
function recordedSpans(tracks) {
  const by = {};
  tracks.forEach(function (k) {
    if (!k.start || !k.end || String(k.id).indexOf('tl_') === 0) return;
    const base = String(k.id).split('_').slice(0, 2).join('_'), a = Date.parse(k.start) - 180000, b = Date.parse(k.end) + 180000;
    by[base] = by[base] ? [Math.min(by[base][0], a), Math.max(by[base][1], b)] : [a, b];
  });
  return Object.keys(by).map(function (k) { return by[k]; });
}

/* ---- Apple Health, as the Health shortcut writes it: one line per day, "Nov 3, 2026 at 12:56 AM9861" (steps, whole numbers) and
   "Nov 3, 2026 at 12:56 AM9.861" (distance, with decimals), in any order. Identical in index.html and Code.gs. ---- */
function healthDays(text, unit) {
  const MON = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  const pad = function (n) { return String(n).padStart(2, '0'); };
  const num = function (s) {
    s = String(s).trim();
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return s.replace(/,/g, '');   // 14,418
    return s.replace(',', '.');                                            // 10,49 where commas are decimals
  };
  const days = {};
  let asked = String(unit || '').toLowerCase(), pending = '';
  String(text || '').replace(/[\u00a0\u202f\u2009]/g, ' ').split(/\r?\n/).forEach(function (line) {
    let m, day = '', rest = line.trim();
    if ((m = rest.match(/(\d{4})-(\d{2})-(\d{2})/))) day = m[0];
    else if ((m = rest.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/)) && MON.indexOf(m[1].slice(0, 3).toLowerCase()) >= 0) day = m[3] + '-' + pad(MON.indexOf(m[1].slice(0, 3).toLowerCase()) + 1) + '-' + pad(m[2]);
    else if ((m = rest.match(/(\d{1,2})\.?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/)) && MON.indexOf(m[2].slice(0, 3).toLowerCase()) >= 0) day = m[3] + '-' + pad(MON.indexOf(m[2].slice(0, 3).toLowerCase()) + 1) + '-' + pad(m[1]);
    if (day) {
      rest = rest.slice(m.index + m[0].length).replace(/^[\s,T]*(?:at\s+)?\d{1,2}:\d{2}(?::\d{2}(?!\d))?\s*(?:[ap]\.?m\.?)?/i, '');
      pending = day;
    } else if (!pending) return;
    const v = rest.match(/(\d[\d.,]*)\s*(km|mi|miles?|m|count|steps)?\s*$/i);
    if (!v) return;
    const s = num(v[1]), n = parseFloat(s), u = (v[2] || '').toLowerCase();
    if (/^(km|mi)/.test(u)) asked = asked || u.slice(0, 2);
    const d = days[pending] || (days[pending] = {});
    if (n > 0) { if (/^(km|mi)/.test(u) || (/\./.test(s) && !/count|steps/.test(u))) d.dist = n; else d.steps = Math.round(n); }
    pending = '';
  });
  const list = Object.keys(days).sort().map(function (d) { return { day: d, steps: days[d].steps || 0, dist: days[d].dist || 0 }; })
    .filter(function (x) { return x.steps || x.dist; });
  // miles or kilometres? A step is about 0.7 m; read as km, a list in miles would make it under 0.58
  if (!/^(km|mi)/.test(asked)) {
    let st = 0, ds = 0;
    list.forEach(function (x) { if (x.steps && x.dist) { st += x.steps; ds += x.dist; } });
    asked = st && ds * 1000 / st < 0.58 ? 'mi' : 'km';
  }
  return { unit: /^mi/.test(asked) ? 'mi' : 'km', days: list.map(function (x) { return { day: x.day, steps: x.steps, walk_m: Math.round(x.dist * (/^mi/.test(asked) ? 1609.344 : 1000)) }; }) };
}

/** Google Maps' Timeline export, shared to "Send to Travel Hub". Fills the days of one trip: the one asked for, else the one you're on,
    else the last one you came back from. Only that trip's dates are read, and nothing else in the file is kept. */
function timelineIn(text, p) {
  const today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  const trips = readTable('Trips').filter(function (t) { return t.start && t.start <= shiftDay(today, 1); });
  const asked = p.trip && String(p.trip).toLowerCase() !== 'auto' ? resolveTripParam(p.trip) : '';
  const ends = function (t) { return t.end || t.start; };
  const trip = trips.filter(function (t) { return asked ? t.id === asked : ends(t) >= shiftDay(today, -1); })[0] ||
    trips.slice().sort(function (a, b) { return ends(b).localeCompare(ends(a)); })[0];
  const say = function (msg) { if (p.format === 'text') return msg; throw new Error(msg); };
  if (!trip) return say('That looks like your Timeline, but there\'s no trip to add it to yet.');
  const tz = trip.timezone || 'UTC';
  let segs;
  try { segs = timelineSegs(text, shiftDay(trip.start, -2)); } catch (e) { return say('Couldn\'t read that Timeline file. Export it again and share it straight from Google Maps.'); }
  const mine = readTable('Tracks').filter(function (k) { return k.trip_id === trip.id; });
  const clock = function (iso, f) { return Utilities.formatDate(new Date(iso), tz, f); };
  const rows = timelineRows(segs, Date.parse(shiftDay(trip.start, -1) + 'T00:00:00Z'), Date.parse(shiftDay(ends(trip), 2) + 'T00:00:00Z'), recordedSpans(mine));
  const skip = JSON.parse(PropertiesService.getScriptProperties().getProperty('TL_SKIP') || '[]');
  const ok = rows.filter(function (r) {
    let d = clock(r.start, 'yyyy-MM-dd');
    if (clock(r.start, 'HH:mm') < '04:00') d = shiftDay(d, -1);
    r.day = d; r.trip_id = trip.id; r.timezone = tz; r.start_time = clock(r.start, 'HH:mm'); r.end_time = clock(r.end, 'HH:mm');
    return d >= trip.start && d <= ends(trip) && skip.indexOf(r.id) < 0;
  });
  if (!ok.length) return say('Read your Timeline: nothing to add to ' + trip.name + '. Your own recordings already cover it, or Timeline has nothing for those days.');
  return withLock(function () {
    const out = saveTimeline(ok);
    if (p.format !== 'text') return out.rows;
    if (!out.fresh) return 'Timeline: ' + trip.name + ' already has all of that.';
    const n = ok.filter(function (r) { return r.kind; }).length, w = ok.length - n, days = {};
    ok.forEach(function (r) { days[r.day] = 1; });
    const list = Object.keys(days).sort(), word = function (d) { return Utilities.formatDate(new Date(d + 'T12:00:00Z'), 'UTC', 'd MMM'); };
    return 'Timeline, ' + trip.name + ': ' + [w ? w + (w === 1 ? ' walk' : ' walks') : '', n ? n + (n === 1 ? ' ride' : ' rides') : ''].filter(String).join(' and ') +
      ' on ' + list.length + (list.length === 1 ? ' day' : ' days') + ' (' + word(list[0]) + (list.length > 1 ? ' to ' + word(list[list.length - 1]) : '') + '), ' + out.fresh + ' of them new.';
  });
}

/** Writes Timeline rows in one go. A walk already there is refreshed (its name, note and Train / Bus / Car stay); an older reading of
    the same stretch under another id makes way. Call inside withLock. */
function saveTimeline(rows) {
  const sh = sheet('Tracks');
  if (headersOf(sh).indexOf('kind') < 0) setup();
  const now = new Date().toISOString(), have = {}, ids = {};
  let fresh = 0;
  rows.forEach(function (r) { ids[r.id] = 1; });
  readTable('Tracks').filter(function (k) { return /^tl_/.test(k.id); }).forEach(function (k) {
    have[k.id] = k;
    if (ids[k.id] || !rows.some(function (r) { return r.trip_id === k.trip_id && overlapMs(r, k) > 0.5 * (Date.parse(k.end) - Date.parse(k.start)); })) return;
    deleteRow('Tracks', k.id);
  });
  const add = [];
  rows.forEach(function (r) {
    const k = have[r.id];
    r.updated = now;
    if (!k) { r.created = r.created || now; add.push(r); fresh++; return; }
    r.title = k.title; r.note = k.note; r.created = k.created;
    if (r.kind && k.kind && k.kind !== 'ride') r.kind = k.kind;
    if (k.polyline !== r.polyline || k.end !== r.end || k.kind !== r.kind) updateRow('Tracks', r.id, r);
  });
  if (add.length) {
    const hdr = headersOf(sh), range = sh.getRange(sh.getLastRow() + 1, 1, add.length, hdr.length);
    range.setNumberFormat('@');
    range.setValues(add.map(function (r) { return hdr.map(function (h) { return r[h] !== undefined && r[h] !== null ? String(r[h]) : ''; }); }));
  }
  return { rows: rows, fresh: fresh };
}
function overlapMs(a, b) { return Math.max(0, Math.min(Date.parse(a.end), Date.parse(b.end)) - Math.max(Date.parse(a.start), Date.parse(b.start))); }
function skipTimeline(id) {
  const props = PropertiesService.getScriptProperties(), list = JSON.parse(props.getProperty('TL_SKIP') || '[]');
  if (list.indexOf(id) < 0) props.setProperty('TL_SKIP', JSON.stringify(list.concat([id]).slice(-400)));
}
