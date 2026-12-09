# YT Music Playlist Embed

A Spotify-style embeddable player for YouTube Music playlists, including **private** ones. Host it free on GitHub Pages and drop it into Notion.

- **Builder** (`index.html`): upload screenshots of a playlist, Claude reads the songs, each song is matched to a YouTube video, then you edit, customize and publish.
- **Widget** (`widget.html`): the player you embed. The whole playlist is packed into the link, so there's no database and no server.

## 1. Put it on GitHub Pages

1. Create a new **public** repo (for example `yt-embed`) and upload everything in this folder, keeping the `css/` and `js/` folders and the `.nojekyll` file.
2. In the repo, open **Settings → Pages → Build and deployment**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`, then **Save**.
3. After a minute your builder is live at `https://YOUR-USERNAME.github.io/yt-embed/`.

## 2. Add your API keys (in the builder, top right)

Keys are stored only in your browser's localStorage. They never go into the repo or into embed links, and the widget needs no keys at all.

| Key | Used for | Where to get it |
|---|---|---|
| Anthropic API key | Reading songs from screenshots | console.anthropic.com → API Keys. Set a monthly spend limit. |
| YouTube Data API v3 key | Finding each song's video, durations | console.cloud.google.com → new project → enable **YouTube Data API v3** → Credentials → **Create API key** |

**Lock down the YouTube key:** under *Application restrictions* choose **Websites** and add `https://YOUR-USERNAME.github.io/*`. Under *API restrictions*, allow only YouTube Data API v3.

The default Claude model is `claude-sonnet-5-5`. `claude-haiku-5-5` is cheaper and usually good enough for clear screenshots.

## 3. Make a widget

1. **Import.** Drop, paste or choose screenshots of your playlist. Long scrolling screenshots get sliced automatically. Click **Identify songs**.
2. **Check matches.** Each song is auto-matched, preferring YouTube Music's official "Artist - Topic" uploads. Songs marked orange are worth a look. Click **Change** to pick another result, search again, or paste a link.
3. **Add more songs** by name and artist, or by pasting a YouTube / YT Music link.
4. **Customize** the title, subtitle, cover, theme, accent colour, player shape, corner radius, thumbnails, loop and shuffle. The live preview updates as you go.
5. **Publish** and copy the embed link.

## 4. Add it to Notion

Type `/embed`, paste the link, click **Embed link**, then drag the block to about 460px tall. The widget adapts to the block's width.

To change a published playlist, open **Edit a playlist you already published** in the builder, paste the old link, make your edits, publish again and replace the link in Notion.

## Good to know

- **Ads.** Playback goes through YouTube's official embedded player, so YouTube decides whether an ad plays. This tool doesn't block ads, because that breaks YouTube's API terms and gets embeds shut off. For no ads, watch while signed in to a **YouTube Premium** account in the same browser, and don't block youtube.com cookies.
- **The video stays visible.** YouTube requires the embedded player to be visible and at least 200×200px, so the "artwork" area *is* the player. Before you press play it shows a cover. After that it shows the video.
- **Unplayable songs.** Some uploads block embedding. The builder filters those out of searches and flags any that slip through, and the widget skips them.
- **Quota.** A YouTube search costs 100 of your 10,000 free daily units, so roughly 100 song matches a day. Duration lookups are almost free. Pasting links costs nothing.
- **Link length.** About 60–70 characters per song. Playlists of 100+ songs automatically switch to storing the data after `#` in the link.
- **Keyboard (widget).** Space plays/pauses. Shift + ← / → goes to the previous/next song.

## Files

```
index.html      builder page
widget.html     the embeddable player
css/builder.css builder styles
js/builder.js   builder logic (Claude + YouTube Data API calls, editor, publish)
js/codec.js     packs/unpacks the playlist into the link (shared)
.nojekyll       tells GitHub Pages to serve files as-is
```
