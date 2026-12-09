// Builder: song list (from a Claude chat) -> YouTube matching -> editable playlist -> customize -> publish link.
// Runs entirely in the browser. The only key it uses is a free YouTube Data API key.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const LS = { youtube: 'ytpe.youtubeKey', github: 'ytpe.githubToken', draft: 'ytpe.draft' };
  // muted, Spotify-embed-like card colours (pale ones automatically get dark text)
  const SWATCHES = ['#8a6d2b', '#a4471c', '#7b3e4f', '#4f6283', '#2f4d7a', '#2f7370', '#5f7458', '#8a6a86', '#6e6e73', '#b3727f', '#c49a5a', '#e8c8d0'];

  // ---------- state ----------
  let pl = Object.assign({}, PLCodec.DEFAULTS, { tracks: [] });   // tracks carry extra builder-only fields
  let openPicker = null;       // uid of track whose match picker is open
  let uidSeq = 1;
  const uid = () => 't' + Date.now().toString(36) + (uidSeq++);

  const keys = () => ({ youtube: localStorage.getItem(LS.youtube) || '' });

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
  //  Import: prompt for a normal Claude chat -> pasted song list
  // =====================================================================
  const CHAT_PROMPT = [
    "I'm attaching screenshots of a YouTube Music playlist, in scroll order. Consecutive screenshots may overlap.",
    'List every song in the playlist from top to bottom.',
    '',
    'Reply with ONLY one code block in exactly this format, and nothing else:',
    'Playlist: <playlist name, if visible>',
    '<song title> — <artist>',
    '<song title> — <artist>',
    '',
    'Rules:',
    '- Use the title as shown. If it is cut off with "…", complete it only if you are sure; otherwise keep the visible part.',
    '- Artist names only. YouTube Music often shows "Artist • Album" or "Artist • 3:45" — drop the album, duration and view counts.',
    '- Skip anything that is not a playlist entry: the Suggestions/Recommended section, ads, headers, buttons, the now-playing bar.',
    '- Where screenshots overlap, list each song only once.',
    '- No numbering, no bullets.'
  ].join('\n');

  // Accepts Claude's format plus common variations: numbering, bullets, "-", "–", "by", tabs, code fences.
  function parseList(text) {
    let title = '';
    const songs = [];
    String(text || '').split(/\r?\n/).forEach(raw => {
      let line = raw.trim();
      if (!line || /^```/.test(line)) return;
      const pm = line.match(/^playlist(?:\s+(?:name|title))?\s*[:：]\s*(.*)$/i);
      if (pm) { if (!title) title = pm[1].replace(/^<.*>$/, '').trim(); return; }
      line = line.replace(/^(\d+\s*[\.\):]|[-*•·])\s+/, '').replace(/\*\*/g, '').trim();
      if (!line) return;
      let t = line, a = '';
      let parts = line.split(/\s+[—–]\s+/);
      if (parts.length >= 2) { t = parts[0]; a = parts.slice(1).join(' — '); }
      else if (line.includes('\t')) { parts = line.split('\t'); t = parts[0]; a = parts[1] || ''; }
      else if (/\s+by\s+/i.test(line)) { const i = line.search(/\s+by\s+/i); t = line.slice(0, i); a = line.slice(i).replace(/^\s+by\s+/i, ''); }
      else { const i = line.lastIndexOf(' - '); if (i > 0) { t = line.slice(0, i); a = line.slice(i + 3); } }
      t = t.trim().replace(/^["“'](.*)["”']$/, '$1');
      a = a.replace(/\s*[•·].*$/, '').trim();
      if (t) songs.push({ title: t, artist: a });
    });
    return { title, songs };
  }

  async function importList() {
    const { title, songs: raw } = parseList($('listInput').value);
    const seen = new Set();
    const songs = raw.filter(s => { const k = norm(s.title) + '|' + norm(s.artist); if (seen.has(k)) return false; seen.add(k); return true; });
    if (!songs.length) { status($('importStatus'), 'Couldn’t find any songs in that text. Each line should look like “Song title — Artist”.', true); return; }
    if ($('replaceMode').checked) { pl.tracks = []; openPicker = null; }
    if (title && (!pl.title || pl.title === PLCodec.DEFAULTS.title)) { pl.title = title; fillCustomize(); }
    const added = songs.map(s => ({ uid: uid(), id: null, title: s.title, artist: s.artist, duration: 0, status: 'pending' }));
    pl.tracks.push(...added);
    $('listInput').value = '';
    $('importList').disabled = true;
    status($('importStatus'), 'Added ' + songs.length + ' song' + (songs.length > 1 ? 's' : '') + (raw.length > songs.length ? ' (' + (raw.length - songs.length) + ' duplicate' + (raw.length - songs.length > 1 ? 's' : '') + ' skipped)' : '') + '.');
    render(); save();
    await matchTracks(added);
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
    if (!keys().youtube) { box.innerHTML = '<p class="status err">Searching needs a YouTube Data API key (YouTube key, top right). You can still paste a YouTube or YT Music link.</p>'; return; }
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
    setCoverPreview();
    $('fAccent').value = /^#[0-9a-f]{6}$/i.test(pl.accent) ? pl.accent : '#e5484d';
    $('fRadius').value = pl.radius;
    $('fThumbs').checked = pl.thumbs; $('fLoop').checked = pl.loop; $('fShuffle').checked = pl.shuffle;
    document.querySelectorAll('#fPage button').forEach(b => b.classList.toggle('on', b.dataset.v === (pl.page || 'auto')));
    document.querySelectorAll('.sw').forEach(b => b.classList.toggle('on', b.dataset.c.toLowerCase() === pl.accent.toLowerCase()));
  }
  const localCovers = {};   // uploaded cover URL -> local data URL (shown until GitHub Pages publishes the file)
  function setCoverPreview() {
    const img = $('coverPreview'), u = (pl.cover || '').trim();
    img.onerror = () => { img.onerror = null; img.src = 'assets/cover-default.jpg'; if (u) toast('That image link didn’t load, so the default cover will show'); };
    img.src = localCovers[u] || (/^https?:\/\//i.test(u) ? u : 'assets/cover-default.jpg');
  }

  // ---------- cover upload (to the user's own repo via the GitHub API) ----------
  function repoInfo() {
    const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
    const repo = location.pathname.split('/').filter(Boolean)[0];
    return m && repo && !/\.html$/i.test(repo) ? { owner: m[1], repo } : null;
  }
  // Centre-crop to a square and shrink, so covers load fast and stay small in the repo.
  async function squareImage(file, size) {
    const bmp = await createImageBitmap(file);
    const s = Math.min(bmp.width, bmp.height), out = Math.min(size, s);
    const c = document.createElement('canvas');
    c.width = c.height = out;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, out, out);
    bmp.close && bmp.close();
    let blob = await new Promise(r => c.toBlob(r, 'image/webp', 0.86)), ext = 'webp';
    if (!blob || blob.type !== 'image/webp') { blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88)); ext = 'jpg'; }
    return { blob, ext, preview: c.toDataURL('image/jpeg', 0.85) };
  }
  function bytesToB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function uploadCover(file) {
    const msg = (t, err) => { const el = $('coverStatus'); el.textContent = t; el.style.color = err ? 'var(--bad)' : ''; };
    if (!file || !file.type.startsWith('image/')) { msg('That file isn’t an image.', true); return; }
    const info = repoInfo();
    if (!info) { msg('Uploading only works on your GitHub Pages site (…github.io/ytm-playlists).', true); return; }
    const token = localStorage.getItem(LS.github) || '';
    if (!token) { msg('Add a GitHub token first (🔑 Keys), so the builder can save the picture in your repo.', true); openSettings(); $('kGithub').focus(); return; }
    const drop = $('coverDrop');
    drop.classList.add('busy');
    msg('Uploading…');
    try {
      const { blob, ext, preview } = await squareImage(file, 600);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const name = [...digest.slice(0, 6)].map(b => b.toString(16).padStart(2, '0')).join('') + '.' + ext;
      const path = 'covers/' + name;
      const r = await fetch('https://api.github.com/repos/' + info.owner + '/' + info.repo + '/contents/' + path, {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        body: JSON.stringify({ message: 'Add playlist cover ' + name, content: bytesToB64(bytes) })
      });
      // 422 = this exact picture is already in the repo (same name = same content), which is fine
      if (!r.ok && r.status !== 422) {
        const why = r.status === 401 ? 'GitHub rejected the token. Check it in 🔑 Keys (it may have expired).'
          : (r.status === 403 || r.status === 404) ? 'The token can’t write to this repo. Make sure it has access to ' + info.repo + ' with Contents: Read and write.'
          : 'GitHub upload failed (' + r.status + ').';
        throw new Error(why);
      }
      const url = location.origin + '/' + info.repo + '/' + path;
      localCovers[url] = preview;
      pl.cover = url;
      save(); fillCustomize(); schedulePreview();
      msg('Uploaded ✓ GitHub Pages takes about a minute to publish it. The widget shows the default cover until then.');
      waitForPublish(url);
    } catch (e) {
      msg(e.message || String(e), true);
    } finally {
      drop.classList.remove('busy');
    }
  }
  // Poll until GitHub Pages serves the new file, then refresh the live preview.
  async function waitForPublish(url) {
    for (let i = 0; i < 24; i++) {
      await sleep(10000);
      try {
        const r = await fetch(url + '?check=' + Date.now(), { method: 'HEAD', cache: 'no-store' });
        if (r.ok) {
          if (pl.cover === url) { pvLast = ''; schedulePreview(); $('coverStatus').textContent = 'Cover is live ✓'; }
          return;
        }
      } catch (e) { /* keep waiting */ }
    }
  }
  function wireCustomize() {
    const sw = $('swatches');
    SWATCHES.forEach(c => { const b = document.createElement('button'); b.className = 'sw'; b.dataset.c = c; b.style.background = c; b.title = c; sw.insertBefore(b, $('fAccent')); });
    const changed = () => { save(); fillCustomize(); schedulePreview(); };
    $('fTitle').addEventListener('input', e => { pl.title = e.target.value; save(); schedulePreview(); });
    $('fSubtitle').addEventListener('input', e => { pl.subtitle = e.target.value; save(); schedulePreview(); });
    $('fCover').addEventListener('change', e => { pl.cover = e.target.value.trim(); changed(); });
    $('coverUpload').addEventListener('click', () => $('coverFile').click());
    $('coverFile').addEventListener('change', e => { uploadCover(e.target.files[0]); e.target.value = ''; });
    $('coverClear').addEventListener('click', () => { pl.cover = ''; $('coverStatus').textContent = 'Using the default cover.'; $('coverStatus').style.color = ''; changed(); });
    const cd = $('coverDrop');
    ['dragenter', 'dragover'].forEach(ev => cd.addEventListener(ev, e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); cd.classList.add('over'); } }));
    ['dragleave', 'drop'].forEach(ev => cd.addEventListener(ev, () => cd.classList.remove('over')));
    cd.addEventListener('drop', e => { e.preventDefault(); uploadCover(e.dataTransfer.files[0]); });
    $('fAccent').addEventListener('input', e => { pl.accent = e.target.value; changed(); });
    $('fRadius').addEventListener('input', e => { pl.radius = +e.target.value; changed(); });
    $('fThumbs').addEventListener('change', e => { pl.thumbs = e.target.checked; changed(); });
    $('fLoop').addEventListener('change', e => { pl.loop = e.target.checked; changed(); });
    $('fShuffle').addEventListener('change', e => { pl.shuffle = e.target.checked; changed(); });
    sw.addEventListener('click', e => { const b = e.target.closest('.sw'); if (b) { pl.accent = b.dataset.c; changed(); } });
    $('fPage').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { pl.page = b.dataset.v; changed(); } });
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
    $('kYouTube').value = keys().youtube;
    $('kGithub').value = localStorage.getItem(LS.github) || '';
    $('settings').returnValue = '';
    $('settings').showModal();
  }
  function updateBanner() { $('keyBanner').hidden = !!keys().youtube; }

  // =====================================================================
  //  Boot
  // =====================================================================
  function boot() {
    ['ytpe.anthropicKey', 'ytpe.model'].forEach(k => localStorage.removeItem(k));   // left over from the old Claude API version
    restore();
    wireTracks();
    wireCustomize();
    fillCustomize();
    render();
    updateBanner();
    sizePreview();
    updatePreview();

    // import
    $('copyPrompt').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(CHAT_PROMPT); toast('Prompt copied, now paste it into Claude'); }
      catch (e) { $('listInput').value = CHAT_PROMPT; $('listInput').select(); toast('Copy the selected prompt, then clear the box'); }
    });
    $('listInput').addEventListener('input', () => { $('importList').disabled = !$('listInput').value.trim(); });
    $('importList').addEventListener('click', importList);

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
      localStorage.setItem(LS.youtube, $('kYouTube').value.trim());
      localStorage.setItem(LS.github, $('kGithub').value.trim());
      updateBanner();
      toast('Keys saved in this browser');
    });
  }
  boot();
})();
