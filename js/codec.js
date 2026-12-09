// Shared playlist codec: playlist object <-> compact, compressed, URL-safe string.
// Used by both the builder (index.html) and the widget (widget.html).
(function (global) {
  'use strict';

  const DEFAULTS = {
    title: 'My playlist',
    subtitle: '',
    cover: '',          // optional image URL; empty = mosaic of the first tracks
    theme: 'dark',      // 'dark' | 'light'
    accent: '#e5484d',
    shape: 'wide',      // 'wide' (356x200 player) | 'square' (200x200 player)
    radius: 14,
    page: 'auto',       // colour scheme of the page it's embedded in: 'auto' | 'dark' | 'light'
    thumbs: true,       // show thumbnails in track list
    loop: true,         // loop the playlist
    shuffle: false,     // start shuffled
    tracks: []          // [{ id, title, artist, duration }]
  };

  // ---- base64url ----
  function toB64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64Url(str) {
    str = str.replace(/-/g, '+').replace(/_/g, '/');
    while (str.length % 4) str += '=';
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function through(bytes, stream) {
    const s = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(s).arrayBuffer());
  }

  // ---- compact packing (short keys keep the URL small) ----
  function pack(p) {
    const o = { v: 1 };
    if (p.title) o.n = p.title;
    if (p.subtitle) o.s = p.subtitle;
    if (p.cover) o.c = p.cover;
    if (p.theme !== DEFAULTS.theme) o.th = p.theme;
    if (p.accent !== DEFAULTS.accent) o.a = p.accent;
    if (p.shape !== DEFAULTS.shape) o.sh = p.shape;
    if (p.radius !== DEFAULTS.radius) o.r = p.radius;
    if (p.page && p.page !== DEFAULTS.page) o.pg = p.page;
    let f = 0;
    if (p.thumbs) f |= 1;
    if (p.loop) f |= 2;
    if (p.shuffle) f |= 4;
    o.f = f;
    o.t = (p.tracks || []).filter(t => t.id).map(t => {
      const row = [t.id, t.title || '', t.artist || ''];
      if (t.duration) row.push(Math.round(t.duration));
      return row;
    });
    return o;
  }
  function unpack(o) {
    if (!o || o.v !== 1) throw new Error('Unsupported playlist format');
    const f = typeof o.f === 'number' ? o.f : 3;
    return {
      title: o.n || '',
      subtitle: o.s || '',
      cover: o.c || '',
      theme: o.th || DEFAULTS.theme,
      accent: o.a || DEFAULTS.accent,
      shape: o.sh || DEFAULTS.shape,
      radius: typeof o.r === 'number' ? o.r : DEFAULTS.radius,
      page: o.pg || DEFAULTS.page,
      thumbs: !!(f & 1),
      loop: !!(f & 2),
      shuffle: !!(f & 4),
      tracks: (o.t || []).map(r => ({ id: r[0], title: r[1] || '', artist: r[2] || '', duration: r[3] || 0 }))
    };
  }

  async function encode(playlist) {
    const json = new TextEncoder().encode(JSON.stringify(pack(Object.assign({}, DEFAULTS, playlist))));
    const z = await through(json, new CompressionStream('deflate-raw'));
    return toB64Url(z);
  }
  async function decode(str) {
    const z = fromB64Url(str);
    const json = await through(z, new DecompressionStream('deflate-raw'));
    return unpack(JSON.parse(new TextDecoder().decode(json)));
  }

  // Pull the encoded payload out of any widget URL (?p=... or #p=...)
  function payloadFromUrl(href) {
    const u = new URL(href, location.href);
    const q = u.searchParams.get('p');
    if (q) return q;
    const h = new URLSearchParams(u.hash.replace(/^#/, ''));
    return h.get('p');
  }

  global.PLCodec = { DEFAULTS, encode, decode, payloadFromUrl };
})(window);
