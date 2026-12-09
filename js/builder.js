// Builder: screenshots -> Claude -> YouTube matching -> editable playlist -> customize -> publish link.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const LS = { anthropic: 'ytpe.anthropicKey', youtube: 'ytpe.youtubeKey', model: 'ytpe.model', draft: 'ytpe.draft' };
  const DEFAULT_MODEL = 'claude-sonnet-5-5';
  const SWATCHES = ['#e5484d', '#ff8a3d', '#f5c542', '#3ecf8e', '#1db954', '#2fb4ff', '#6e56cf', '#e93d82', '#ffffff', '#8b8d98'];
  const MAX_IMAGES_PER_CALL = 16;

  // ---------- state ----------
  let pl = Object.assign({}, PLCodec.DEFAULTS, { tracks: [] });   // tracks carry extra builder-only fields
  let shots = [];              // [{ id, file, url }]
  let openPicker = null;       // uid of track whose match picker is open
  let uidSeq = 1;
  const uid = () => 't' + Date.now().toString(36) + (uidSeq++);

  const keys = () => ({
    anthropic: localStorage.getItem(LS.anthropic) || '',
    youtube: localStorage.getItem(LS.youtube) || '',
    model: localStorage.getItem(LS.model) || DEFAULT_MODEL
  });

  // ---------- helpers ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const decodeEntities = s => { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; };
  const fmt = s => { s = Math.round(s || 0); const m = Math.floor(s / 60), x = String(s % 60).padStart(2, '0'); return m >= 60 ? Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ':' + x : m + ':' + x; };
  const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200); }
  function status(el, msg, err) { el.textContent = msg || ''; el.classList.toggle('err', !!err); }

  function parseYouTubeId(str) {
    str = String(str || '').trim();
    if (/^[\w-]{11}$/.test(str)) return str;
    try {
      const u = new URL(str);
      if (/(^|\.)youtu\.be$/.test(u.hostname)) return (u.pathname.slice(1).match(/^[\w-]{11}/) || [])[0] || null;
      if (/(^|\.)youtube(-nocookie)?\.com$/.test(u.hostname)) {
        const v = u.searchParams.get('v');
        if (v && /^[\w-]{11}$/.test(v)) return v;
        const m = u.pathname.match(/\/(?:embed|shorts|live|v)\/([\w-]{11})/);
        if (m) return m[1];
      }
    } catch (e) { /* not a URL */ }
    return null;
  }
  function parseISODuration(d) {
    const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || '');
    return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : 0;
  }
  // Turn a YouTube result into a reasonable (title, artist) pair
  function guessMeta(c) {
    const junk = /\s*[\(\[][^\)\]]*(official|lyric|audio|video|visuali[sz]er|\bmv\b|\bhd\b|4k|remaster)[^\)\]]*[\)\]]/gi;
    let title = c.title.replace(junk, '').replace(/\s*\|.*$/, '').trim();
    let artist = c.channel.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
    if (!/ - Topic$/i.test(c.channel)) {
      const parts = title.split(/\s+[-–—]\s+/);
      if (parts.length >= 2) { artist = parts[0].trim(); title = parts.slice(1).join(' - ').trim(); }
    }
    return { title: title || c.title, artist };
  }

  // ---------- persistence ----------
  function save() {
    try {
      const slim = Object.assign({}, pl, { tracks: pl.tracks.map(t => { const c = Object.assign({}, t); delete c.candidates; if (c.status === 'searching') c.status = 'pending'; return c; }) });
      localStorage.setItem(LS.draft, JSON.stringify(slim));
    } catch (e) { /* storage full or blocked */ }
  }
  function restore() {
    try {
      const d = JSON.parse(localStorage.getItem(LS.draft) || 'null');
      if (d && Array.isArray(d.tracks)) pl = Object.assign({}, PLCodec.DEFAULTS, d);
    } catch (e) { /* ignore */ }
    pl.tracks.forEach(t => { t.uid = t.uid || uid(); });
  }

  // =====================================================================
  //  YouTube Data API
  // =====================================================================
  class QuotaError extends Error {}
  async function ytFetch(path, params) {
    const key = keys().youtube;
    if (!key) throw new Error('NO_YT_KEY');
    const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
    u.search = new URLSearchParams(Object.assign({}, params, { key }));
    const r = await fetch(u);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const reason = data.error && data.error.errors && data.error.errors[0] && data.error.errors[0].reason;
      const msg = (data.error && data.error.message) || ('YouTube API error ' + r.status);
      if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') throw new QuotaError('YouTube daily quota used up — it resets at midnight Pacific time. You can still paste links by hand.');
      throw new Error(decodeEntities(msg.replace(/<[^>]+>/g, '')));
    }
    return data;
  }
  async function ytSearch(q, max) {
    const data = await ytFetch('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: String(max || 6), q });
    return (data.items || []).map(it => ({
      id: it.id.videoId,
      title: decodeEntities(it.snippet.title),
      channel: decodeEntities(it.snippet.channelTitle)
    }));
  }
  async function ytDetails(ids) {
    const out = {};
    for (let i = 0; i < ids.length; i += 50) {
      const data = await ytFetch('videos', { part: 'snippet,contentDetails,status', id: ids.slice(i, i + 50).join(',') });
      (data.items || []).forEach(v => {
        out[v.id] = {
          title: decodeEntities(v.snippet.title), channel: decodeEntities(v.snippet.channelTitle),
          duration: parseISODuration(v.contentDetails.duration), embeddable: v.status.embeddable !== false
        };
      });
    }
    return out;
  }
  function score(c, title, artist) {
    const ct = norm(c.title), ch = norm(c.channel), t = norm(title);
    const a1 = norm(String(artist || '').split(/,|&|\bfeat\.?|\bft\.?|\bx\b|\band\b/i)[0]);
    let s = 0;
    if (/ - Topic$/i.test(c.channel)) s += 4;          // YouTube Music's auto-generated "Artist - Topic" uploads = the album track
    if (/vevo$/i.test(c.channel)) s += 2;
    if (t && ct.includes(t)) s += 3;
    if (a1 && (ch.includes(a1) || ct.includes(a1))) s += 2;
    if (/\bofficial (audio|video|music video)\b/.test(ct)) s += 1;
    const bad = ['live', 'cover', 'karaoke', 'instrumental', 'sped up', 'slowed', 'reverb', 'nightcore', '8d', '1 hour', 'remix', 'reaction', 'tutorial'];
    bad.forEach(w => { if (ct.includes(w) && !t.includes(w)) s -= 3; });
    if (ct.includes('lyrics') && !t.includes('lyrics')) s -= 1;
    return s;
  }

  // Match queue (3 at a time)
  let matching = false;
  async function matchTracks(list) {
    if (!keys().youtube) {
      list.forEach(t => { if (!t.id) t.status = 'nokey'; });
      render(); save();
      status($('matchStatus'), 'No YouTube key yet — add one in API keys to auto-match, or use “Change” on a song to paste a link.', true);
      return;
    }
    matching = true;
    list.forEach(t => { t.status = 'searching'; });
    render();
    let done = 0, stop = null;
    const queue = list.slice();
    const worker = async () => {
      while (queue.length && !stop) {
        const t = queue.shift();
        try {
          const cands = await ytSearch((t.title + ' ' + (t.artist || '')).trim(), 6);
          t.candidates = cands;
          if (!cands.length) { t.status = 'notfound'; }
          else {
            const ranked = cands.map(c => ({ c, s: score(c, t.title, t.artist) })).sort((a, b) => b.s - a.s);
            const best = ranked[0];
            t.id = best.c.id; t.ytTitle = best.c.title; t.channel = best.c.channel; t.duration = 0;
            t.status = best.s >= 4 ? 'matched' : 'review';
          }
        } catch (e) {
          if (e instanceof QuotaError) { stop = e; t.status = 'pending'; queue.forEach(q => { q.status = 'pending'; }); break; }
          t.status = 'error'; t.error = e.message;
        }
        done++;
        status($('matchStatus'), 'Finding songs on YouTube… ' + done + ' / ' + list.length);
        renderRow(t);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await refreshDetails();
    matching = false;
    render(); save(); schedulePreview();
    const review = pl.tracks.filter(t => t.status === 'review').length;
    const missing = pl.tracks.filter(t => !t.id).length;
    if (stop) status($('matchStatus'), stop.message, true);
    else status($('matchStatus'), [review ? review + ' match' + (review > 1 ? 'es' : '') + ' worth a quick check (orange).' : '', missing ? missing + ' song' + (missing > 1 ? 's' : '') + ' still without a video.' : ''].filter(Boolean).join(' ') || 'All songs matched ✓');
  }
  // Fill durations / embeddable flags for matched tracks (1 quota unit per 50 videos)
  async function refreshDetails() {
    const need = pl.tracks.filter(t => t.id && !t.duration);
    if (!need.length || !keys().youtube) return;
    try {
      const det = await ytDetails([...new Set(need.map(t => t.id))]);
      need.forEach(t => {
        const d = det[t.id];
        if (!d) return;
        t.duration = d.duration; t.ytTitle = t.ytTitle || d.title; t.channel = t.channel || d.channel;
        if (!d.embeddable) t.status = 'blocked';
      });
    } catch (e) { /* non-fatal */ }
  }

  // =====================================================================
  //  Screenshots -> Claude
  // =====================================================================
  function addShots(files) {
    [...files].filter(f => f.type.startsWith('image/')).forEach(f => shots.push({ id: uid(), file: f, url: URL.createObjectURL(f) }));
    renderShots();
  }
  function renderShots() {
    $('shots').innerHTML = shots.map(s => '<div class="shot"><img src="' + s.url + '" alt=""><button data-id="' + s.id + '" title="Remove">✕</button></div>').join('');
    $('identify').disabled = !shots.length;
  }
  // Downscale, and slice very tall scrolling screenshots so text stays legible.
  async function prepareImages() {
    const out = [];
    for (const s of shots) {
      const bmp = await createImageBitmap(s.file);
      const { width: w, height: h } = bmp;
      const tall = h / w > 2.2;
      const scale = tall ? Math.min(1, 1200 / w) : Math.min(1, 1800 / Math.max(w, h));
      const W = Math.round(w * scale), H = Math.round(h * scale);
      const sliceH = tall ? Math.round(W * 1.9) : H, overlap = tall ? Math.round(W * 0.15) : 0;
      for (let y = 0; y < H; y += sliceH - overlap) {
        const hh = Math.min(sliceH, H - y);
        if (hh < 40 && y > 0) break;
        const c = document.createElement('canvas');
        c.width = W; c.height = hh;
        c.getContext('2d').drawImage(bmp, 0, y / scale, w, hh / scale, 0, 0, W, hh);
        out.push(c.toDataURL('image/jpeg', 0.88).split(',')[1]);
        if (y + hh >= H) break;
      }
      bmp.close && bmp.close();
    }
    return out;
  }
  const PROMPT = [
    'These images are screenshots of a YouTube Music playlist, in scroll order. Consecutive screenshots may overlap.',
    'List every song that belongs to the playlist, top to bottom, by calling save_playlist.',
    '- title: the song title as shown. If it is cut off with "…", complete it only when you are confident; otherwise keep the visible part.',
    '- artist: only the artist name(s). YouTube Music often shows "Artist • Album" or "Artist • 3:45" — drop the album, duration and view counts.',
    '- Skip anything that is not a playlist entry: the "Suggestions" / "Recommended" section, ads, headers, buttons, the now-playing bar.',
    '- Where screenshots overlap, list each song once.',
    '- If the playlist name is visible, put it in playlist_title.'
  ].join('\n');
  const TOOL = {
    name: 'save_playlist',
    description: 'Save the songs read from the playlist screenshots, in order.',
    input_schema: {
      type: 'object',
      properties: {
        playlist_title: { type: 'string', description: 'Playlist name if visible' },
        songs: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, artist: { type: 'string' } }, required: ['title', 'artist'] } }
      },
      required: ['songs']
    }
  };
  async function askClaude(images, note) {
    const k = keys();
    const content = images.map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }));
    content.push({ type: 'text', text: PROMPT + (note ? '\n\n' + note : '') });
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': k.anthropic,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: k.model, max_tokens: 8000,
        tools: [TOOL], tool_choice: { type: 'tool', name: 'save_playlist' },
        messages: [{ role: 'user', content }]
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const m = (data.error && data.error.message) || ('HTTP ' + r.status);
      throw new Error(r.status === 401 ? 'Your Anthropic API key was rejected. Check it in API keys.' : 'Claude API: ' + m);
    }
    const use = (data.content || []).find(b => b.type === 'tool_use');
    if (!use) throw new Error('Claude did not return a song list. Try clearer screenshots.');
    return use.input;
  }
  async function identify() {
    const k = keys();
    if (!k.anthropic) { status($('importStatus'), 'Add your Anthropic API key first (API keys, top right).', true); openSettings(); return; }
    const btn = $('identify');
    btn.disabled = true;
    try {
      status($('importStatus'), 'Preparing images…');
      const imgs = await prepareImages();
      const found = [];
      let title = '';
      for (let i = 0; i < imgs.length; i += MAX_IMAGES_PER_CALL) {
        const batch = imgs.slice(i, i + MAX_IMAGES_PER_CALL);
        const part = imgs.length > MAX_IMAGES_PER_CALL ? ' (part ' + (i / MAX_IMAGES_PER_CALL + 1) + ' of ' + Math.ceil(imgs.length / MAX_IMAGES_PER_CALL) + ')' : '';
        status($('importStatus'), 'Reading ' + batch.length + ' image' + (batch.length > 1 ? 's' : '') + ' with Claude' + part + '…');
        const note = found.length ? 'Songs already captured from earlier screenshots (do not repeat them if they reappear at the top due to overlap): ' + found.slice(-8).map(s => s.title + ' — ' + s.artist).join('; ') : '';
        const res = await askClaude(batch, note);
        if (res.playlist_title && !title) title = res.playlist_title;
        (res.songs || []).forEach(s => { if (s && s.title) found.push({ title: String(s.title).trim(), artist: String(s.artist || '').trim() }); });
      }
      // de-duplicate across batches
      const seen = new Set();
      const songs = found.filter(s => { const key = norm(s.title) + '|' + norm(s.artist); if (seen.has(key)) return false; seen.add(key); return true; });
      if (!songs.length) { status($('importStatus'), 'No songs found in those screenshots.', true); return; }
      if ($('replaceMode').checked) pl.tracks = [];
      if (title && (!pl.title || pl.title === PLCodec.DEFAULTS.title)) { pl.title = title; fillCustomize(); }
      const added = songs.map(s => ({ uid: uid(), id: null, title: s.title, artist: s.artist, duration: 0, status: 'pending' }));
      pl.tracks.push(...added);
      shots.forEach(s => URL.revokeObjectURL(s.url)); shots = []; renderShots();
      status($('importStatus'), 'Found ' + songs.length + ' songs. Matching them on YouTube…');
      render(); save();
      await matchTracks(added);
      status($('importStatus'), 'Found ' + songs.length + ' songs.');
    } catch (e) {
      status($('importStatus'), e.message || String(e), true);
    } finally {
      btn.disabled = !shots.length;
    }
  }

  // =====================================================================
  //  Add songs manually
  // =====================================================================
  let lastResults = [];
  async function addSearch(e) {
    e.preventDefault();
    const q = $('addQuery').value.trim();
    if (!q) return;
    const box = $('addResults');
    const id = parseYouTubeId(q);
    if (id) { await addById(id); $('addQuery').value = ''; box.innerHTML = ''; return; }
    if (!keys().youtube) { box.innerHTML = '<p class="status err">Searching needs a YouTube Data API key (API keys, top right). You can still paste a YouTube or YT Music link.</p>'; return; }
    box.innerHTML = '<p class="status">Searching…</p>';
    try {
      lastResults = await ytSearch(q, 6);
      box.innerHTML = lastResults.length ? lastResults.map((c, i) => resultRow(c, 'add', i)).join('') : '<p class="status">No results.</p>';
    } catch (err) { box.innerHTML = '<p class="status err">' + esc(err.message) + '</p>'; }
  }
  function resultRow(c, action, i, label) {
    return '<div class="res"><img onerror="this.classList.add(\'broken\')" src="https://i.ytimg.com/vi/' + esc(c.id) + '/mqdefault.jpg" alt=""><div class="rt"><div>' + esc(c.title) + '</div><div class="ch">' + esc(c.channel) +
      ' · <a href="https://music.youtube.com/watch?v=' + esc(c.id) + '" target="_blank" rel="noopener">listen ↗</a></div></div><button class="btn small" data-act="' + action + '" data-i="' + i + '">' + (label || 'Add') + '</button></div>';
  }
  async function addById(id) {
    const t = { uid: uid(), id, title: 'Untitled', artist: '', duration: 0, status: 'matched' };
    if (keys().youtube) {
      try {
        const d = (await ytDetails([id]))[id];
        if (d) { Object.assign(t, guessMeta(d), { ytTitle: d.title, channel: d.channel, duration: d.duration }); if (!d.embeddable) t.status = 'blocked'; }
      } catch (e) { /* keep placeholder */ }
    }
    pl.tracks.push(t);
    render(); save(); schedulePreview();
    toast('Added “' + t.title + '”');
  }
  function addFromResult(c) {
    pl.tracks.push(Object.assign({ uid: uid(), id: c.id, duration: 0, status: 'matched', ytTitle: c.title, channel: c.channel }, guessMeta(c)));
    render(); save();
    refreshDetails().then(() => { render(); save(); schedulePreview(); });
    toast('Added');
  }

  // =====================================================================
  //  Track list editor
  // =====================================================================
  const CHIP = { review: 'Check match', notfound: 'Not found', searching: 'Searching…', nokey: 'No video yet', pending: 'Waiting', blocked: 'Can’t be embedded', error: 'Error' };
  function rowHTML(t, i) {
    const thumb = t.id ? '<img class="th" onerror="this.classList.add(\'broken\')" src="https://i.ytimg.com/vi/' + esc(t.id) + '/mqdefault.jpg" alt="">' : '<div class="th ph">♪</div>';
    const src = t.id
      ? '↳ <a href="https://music.youtube.com/watch?v=' + esc(t.id) + '" target="_blank" rel="noopener" title="Listen on YouTube Music">' + esc(t.ytTitle || t.id) + '</a>' + (t.channel ? ' · ' + esc(t.channel) : '') + (t.duration ? ' · ' + fmt(t.duration) : '')
      : '';
    const chip = CHIP[t.status] ? '<span class="chip ' + t.status + '" title="' + esc(t.error || '') + '">' + CHIP[t.status] + '</span>' : '';
    let picker = '';
    if (openPicker === t.uid) {
      const cands = (t.candidates || []).map((c, j) => resultRow(c, 'pick', j, c.id === t.id ? 'Selected' : 'Use')).join('');
      picker = '<div class="picker">' +
        '<form class="inline" data-act="psearch"><input name="q" value="' + esc((t.title + ' ' + (t.artist || '')).trim()) + '"><button class="btn small">Search</button></form>' +
        '<div class="results">' + cands + '</div>' +
        '<form class="inline" data-act="plink"><input name="link" placeholder="…or paste a YouTube / YT Music link for this song"><button class="btn small">Use link</button></form>' +
        '</div>';
    }
    return '<div class="trk-main"><span class="grip" title="Drag to reorder">⋮⋮</span><span class="idx">' + (i + 1) + '</span>' + thumb +
      '<div class="meta"><input class="ti" data-f="title" value="' + esc(t.title) + '" placeholder="Title"><input class="ar" data-f="artist" value="' + esc(t.artist) + '" placeholder="Artist"><div class="src">' + chip + src + '</div></div>' +
      '<div class="acts"><button class="change" data-act="toggle">' + (openPicker === t.uid ? 'Close' : (t.id ? 'Change' : 'Find')) + '</button><button data-act="up" title="Move up">↑</button><button data-act="down" title="Move down">↓</button><button data-act="del" title="Remove">✕</button></div></div>' + picker;
  }
  function render() {
    const ol = $('tracks');
    ol.innerHTML = '';
    pl.tracks.forEach((t, i) => {
      const li = document.createElement('li');
      li.className = 'trk'; li.dataset.uid = t.uid;
      li.innerHTML = rowHTML(t, i);
      ol.appendChild(li);
    });
    const n = pl.tracks.length, ok = pl.tracks.filter(t => t.id && t.status !== 'blocked').length;
    $('count').textContent = n ? '· ' + n + ' song' + (n > 1 ? 's' : '') + (ok < n ? ' (' + ok + ' ready)' : '') : '';
    $('emptyTracks').hidden = !!n;
  }
  function renderRow(t) {
    const li = document.querySelector('.trk[data-uid="' + t.uid + '"]');
    if (li) li.innerHTML = rowHTML(t, pl.tracks.indexOf(t));
  }
  const byUid = u => pl.tracks.find(t => t.uid === u);

  function wireTracks() {
    const ol = $('tracks');
    ol.addEventListener('input', e => {
      const f = e.target.dataset.f;
      if (!f) return;
      const t = byUid(e.target.closest('.trk').dataset.uid);
      t[f] = e.target.value;
      save(); schedulePreview();
    });
    ol.addEventListener('click', async e => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const li = btn.closest('.trk'), t = byUid(li.dataset.uid), i = pl.tracks.indexOf(t);
      const act = btn.dataset.act;
      if (act === 'del') { pl.tracks.splice(i, 1); if (openPicker === t.uid) openPicker = null; }
      else if (act === 'up' && i > 0) { pl.tracks.splice(i - 1, 0, pl.tracks.splice(i, 1)[0]); }
      else if (act === 'down' && i < pl.tracks.length - 1) { pl.tracks.splice(i + 1, 0, pl.tracks.splice(i, 1)[0]); }
      else if (act === 'toggle') {
        openPicker = openPicker === t.uid ? null : t.uid;
        render();
        if (openPicker && !(t.candidates && t.candidates.length) && keys().youtube) pickerSearch(t, (t.title + ' ' + (t.artist || '')).trim());
        return;
      } else if (act === 'pick') {
        const c = t.candidates[+btn.dataset.i];
        Object.assign(t, { id: c.id, ytTitle: c.title, channel: c.channel, duration: 0, status: 'matched' });
        openPicker = null;
        render(); save();
        await refreshDetails();
      } else return;
      render(); save(); schedulePreview();
    });
    ol.addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.target, t = byUid(form.closest('.trk').dataset.uid);
      if (form.dataset.act === 'psearch') pickerSearch(t, form.q.value);
      if (form.dataset.act === 'plink') {
        const id = parseYouTubeId(form.link.value);
        if (!id) { toast('That doesn’t look like a YouTube link'); return; }
        Object.assign(t, { id, ytTitle: '', channel: '', duration: 0, status: 'matched' });
        openPicker = null;
        await refreshDetails();
        render(); save(); schedulePreview();
      }
    });

    // drag to reorder (only from the grip, so text inputs stay selectable)
    let dragUid = null;
    ol.addEventListener('mousedown', e => { const li = e.target.closest('.trk'); if (li && e.target.closest('.grip')) li.draggable = true; });
    ol.addEventListener('dragstart', e => { const li = e.target.closest('.trk'); dragUid = li.dataset.uid; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragUid); });
    ol.addEventListener('dragover', e => {
      if (!dragUid) return;
      e.preventDefault();
      const li = e.target.closest('.trk');
      ol.querySelectorAll('.drag-over-top,.drag-over-bottom').forEach(x => x.classList.remove('drag-over-top', 'drag-over-bottom'));
      if (!li || li.dataset.uid === dragUid) return;
      const r = li.getBoundingClientRect();
      li.classList.add(e.clientY < r.top + r.height / 2 ? 'drag-over-top' : 'drag-over-bottom');
    });
    ol.addEventListener('drop', e => {
      e.preventDefault();
      const li = e.target.closest('.trk');
      if (li && dragUid && li.dataset.uid !== dragUid) {
        const after = li.classList.contains('drag-over-bottom');
        const moving = pl.tracks.splice(pl.tracks.findIndex(t => t.uid === dragUid), 1)[0];
        let to = pl.tracks.findIndex(t => t.uid === li.dataset.uid) + (after ? 1 : 0);
        pl.tracks.splice(to, 0, moving);
        render(); save(); schedulePreview();
      }
    });
    ol.addEventListener('dragend', e => {
      const li = e.target.closest('.trk'); if (li) { li.classList.remove('dragging'); li.draggable = false; }
      ol.querySelectorAll('.drag-over-top,.drag-over-bottom').forEach(x => x.classList.remove('drag-over-top', 'drag-over-bottom'));
      dragUid = null;
    });
  }
  async function pickerSearch(t, q) {
    if (!keys().youtube) { toast('Add a YouTube API key to search, or paste a link'); return; }
    try { t.candidates = await ytSearch(q, 6); } catch (e) { toast(e.message); return; }
    renderRow(t);
  }

  // =====================================================================
  //  Customize
  // =====================================================================
  function fillCustomize() {
    $('fTitle').value = pl.title; $('fSubtitle').value = pl.subtitle; $('fCover').value = pl.cover;
    $('fAccent').value = /^#[0-9a-f]{6}$/i.test(pl.accent) ? pl.accent : '#e5484d';
    $('fRadius').value = pl.radius;
    $('fThumbs').checked = pl.thumbs; $('fLoop').checked = pl.loop; $('fShuffle').checked = pl.shuffle;
    document.querySelectorAll('#fTheme button').forEach(b => b.classList.toggle('on', b.dataset.v === pl.theme));
    document.querySelectorAll('#fShape button').forEach(b => b.classList.toggle('on', b.dataset.v === pl.shape));
    document.querySelectorAll('.sw').forEach(b => b.classList.toggle('on', b.dataset.c.toLowerCase() === pl.accent.toLowerCase()));
  }
  function wireCustomize() {
    const sw = $('swatches');
    SWATCHES.forEach(c => { const b = document.createElement('button'); b.className = 'sw'; b.dataset.c = c; b.style.background = c; b.title = c; sw.insertBefore(b, $('fAccent')); });
    const changed = () => { save(); fillCustomize(); schedulePreview(); };
    $('fTitle').addEventListener('input', e => { pl.title = e.target.value; save(); schedulePreview(); });
    $('fSubtitle').addEventListener('input', e => { pl.subtitle = e.target.value; save(); schedulePreview(); });
    $('fCover').addEventListener('change', e => { pl.cover = e.target.value.trim(); changed(); });
    $('fAccent').addEventListener('input', e => { pl.accent = e.target.value; changed(); });
    $('fRadius').addEventListener('input', e => { pl.radius = +e.target.value; changed(); });
    $('fThumbs').addEventListener('change', e => { pl.thumbs = e.target.checked; changed(); });
    $('fLoop').addEventListener('change', e => { pl.loop = e.target.checked; changed(); });
    $('fShuffle').addEventListener('change', e => { pl.shuffle = e.target.checked; changed(); });
    sw.addEventListener('click', e => { const b = e.target.closest('.sw'); if (b) { pl.accent = b.dataset.c; changed(); } });
    $('fTheme').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { pl.theme = b.dataset.v; changed(); } });
    $('fShape').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { pl.shape = b.dataset.v; changed(); } });
  }

  // =====================================================================
  //  Preview + publish
  // =====================================================================
  const widgetBase = () => new URL('widget.html', location.href).href;
  const exportable = () => Object.assign({}, pl, { tracks: pl.tracks.filter(t => t.id && t.status !== 'blocked').map(t => ({ id: t.id, title: t.title, artist: t.artist, duration: t.duration })) });
  let pvTimer = null, pvLast = '';
  function schedulePreview() { clearTimeout(pvTimer); pvTimer = setTimeout(updatePreview, 700); }
  async function updatePreview() {
    const data = exportable();
    const enc = await PLCodec.encode(data);
    if (enc === pvLast) return;
    pvLast = enc;
    const f = $('preview');
    const url = widgetBase() + '#p=' + enc;
    if (f.src.split('#')[0] === url.split('#')[0]) f.contentWindow.location.replace(url); else f.src = url;
    const skipped = pl.tracks.length - data.tracks.length;
    $('pvNote').textContent = skipped ? skipped + ' song' + (skipped > 1 ? 's are' : ' is') + ' left out of the widget until they have a playable video.' : '';
  }
  function sizePreview() {
    const f = $('preview'), w = $('pvWidth').value;
    f.style.width = w === '100%' ? '100%' : w + 'px';
    f.style.height = $('pvHeight').value + 'px';
  }
  async function publish() {
    const data = exportable();
    if (!data.tracks.length) { toast('Add at least one song with a video first'); return; }
    const enc = await PLCodec.encode(data);
    let url = widgetBase() + '?p=' + enc;
    let info = data.tracks.length + ' songs · link is ' + url.length.toLocaleString() + ' characters.';
    if (url.length > 7000) {                       // very long query strings can be rejected by the server; the hash part never leaves the browser
      url = widgetBase() + '#p=' + enc;
      info += ' Long playlist, so the data is stored after “#” in the link.';
    }
    if (/^(file:|http:\/\/(localhost|127\.))/.test(location.href)) info += ' ⚠ You are running the builder locally, so this link only works on this computer. Publish from your GitHub Pages site to get a shareable link.';
    const h = $('pvHeight').value;
    $('outUrl').value = url;
    $('openOut').href = url;
    $('outCode').value = '<iframe src="' + url + '" width="100%" height="' + h + '" style="border:0;border-radius:' + pl.radius + 'px" allow="autoplay; encrypted-media; fullscreen" loading="lazy"></iframe>';
    $('outInfo').textContent = info;
    $('outHeight').textContent = h;
    $('publishOut').hidden = false;
    $('outUrl').select();
    try { await navigator.clipboard.writeText(url); toast('Embed link copied'); } catch (e) { /* user can press Copy */ }
  }
  async function loadExisting(e) {
    e.preventDefault();
    const p = PLCodec.payloadFromUrl($('loadUrl').value.trim() || 'x:');
    if (!p) { toast('No playlist found in that link'); return; }
    try {
      const d = await PLCodec.decode(p);
      if (pl.tracks.length && !confirm('Replace the current playlist with the one in this link?')) return;
      d.tracks.forEach(t => { t.uid = uid(); t.status = 'matched'; });
      pl = d;
      fillCustomize(); render(); save(); schedulePreview();
      toast('Loaded ' + d.tracks.length + ' songs');
    } catch (err) { toast('That link is damaged or incomplete'); }
  }

  // =====================================================================
  //  Settings
  // =====================================================================
  function openSettings() {
    const k = keys();
    $('kAnthropic').value = k.anthropic; $('kYouTube').value = k.youtube; $('kModel').value = k.model;
    $('settings').returnValue = '';
    $('settings').showModal();
  }
  function updateBanner() { const k = keys(); $('keyBanner').hidden = !!(k.anthropic && k.youtube); }

  // =====================================================================
  //  Boot
  // =====================================================================
  function boot() {
    restore();
    wireTracks();
    wireCustomize();
    fillCustomize();
    render();
    updateBanner();
    sizePreview();
    updatePreview();

    // import
    $('fileInput').addEventListener('change', e => { addShots(e.target.files); e.target.value = ''; });
    const drop = $('drop');
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); drop.classList.add('over'); } }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('over')));
    drop.addEventListener('drop', e => { e.preventDefault(); addShots(e.dataTransfer.files); });
    document.addEventListener('paste', e => {
      const files = [...(e.clipboardData && e.clipboardData.files || [])].filter(f => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); addShots(files); toast('Screenshot added'); }
    });
    $('shots').addEventListener('click', e => {
      const b = e.target.closest('button[data-id]'); if (!b) return;
      const i = shots.findIndex(s => s.id === b.dataset.id);
      URL.revokeObjectURL(shots[i].url); shots.splice(i, 1); renderShots();
    });
    $('identify').addEventListener('click', identify);

    // add
    $('addForm').addEventListener('submit', addSearch);
    $('addResults').addEventListener('click', e => { const b = e.target.closest('button[data-act="add"]'); if (b) { addFromResult(lastResults[+b.dataset.i]); b.textContent = 'Added ✓'; b.disabled = true; } });

    // list actions
    $('rematch').addEventListener('click', () => {
      if (matching) return;
      const list = pl.tracks.filter(t => !t.id || t.status === 'notfound' || t.status === 'error' || t.status === 'blocked');
      if (!list.length) { toast('Nothing to re-match'); return; }
      list.forEach(t => { if (t.status === 'blocked') t.id = null; });
      matchTracks(list);
    });
    $('clearAll').addEventListener('click', () => { if (pl.tracks.length && confirm('Remove all songs from the playlist?')) { pl.tracks = []; render(); save(); schedulePreview(); } });

    // preview / publish
    $('pvWidth').addEventListener('change', sizePreview);
    $('pvHeight').addEventListener('change', sizePreview);
    $('publish').addEventListener('click', publish);
    $('loadForm').addEventListener('submit', loadExisting);
    document.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', async () => {
      const el = $(b.dataset.copy); el.select();
      try { await navigator.clipboard.writeText(el.value); } catch (e) { document.execCommand('copy'); }
      toast('Copied');
    }));

    // settings
    $('openSettings').addEventListener('click', openSettings);
    $('bannerSettings').addEventListener('click', openSettings);
    $('cancelKeys').addEventListener('click', () => $('settings').close('cancel'));
    $('settings').addEventListener('close', () => {
      if ($('settings').returnValue !== 'save') return;
      localStorage.setItem(LS.anthropic, $('kAnthropic').value.trim());
      localStorage.setItem(LS.youtube, $('kYouTube').value.trim());
      localStorage.setItem(LS.model, $('kModel').value.trim() || DEFAULT_MODEL);
      updateBanner();
      toast('Keys saved in this browser');
    });
  }
  boot();
})();
