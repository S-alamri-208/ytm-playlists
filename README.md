# YT Music Playlist Embed

A Spotify-style embeddable player for YouTube Music playlists, including **private** ones. It's hosted free on GitHub Pages and works in Notion. **Using it costs nothing.**

- **Builder:** https://s-alamri-208.github.io/ytm-playlists/ (`index.html`). Import a song list, match each song to a YouTube video, then edit, customize and publish.
- **Widget** (`widget.html`): the player you embed. The whole playlist is packed into the link, so there's no database and no server.

## One-time setup: a free YouTube key

The builder needs a **YouTube Data API v3 key** to find each song's video. It's free and needs no billing.

1. Go to console.cloud.google.com and create a project.
2. Open **APIs & Services → Library**, find **YouTube Data API v3** and click **Enable**.
3. Open **Credentials → Create credentials → API key**.
4. Edit the key:
   - Under *Application restrictions*, choose **Websites** and add `https://s-alamri-208.github.io/*`.
   - Under *API restrictions*, choose YouTube Data API v3.
5. In the builder, click **🔑 YouTube key** and paste it.

The key is saved only in your browser. It never goes into the repo or into embed links. The widget needs no key at all.

The free quota covers about **100 song searches a day**. Pasting a song's link uses no searches.

## Make a widget

1. **Import.** Click **Copy prompt** and open a new Claude chat. Paste the prompt, attach screenshots of your playlist and send. Claude replies with one song per line (`Song title — Artist`). Paste that list into the builder and click **Add these songs**.
2. **Check matches.** Each song is matched automatically, preferring YouTube Music's official "Artist - Topic" uploads. Songs marked orange are worth a look. Click **Change** to pick another result, search again, or paste a link.
3. **Add more songs** by name and artist, or by pasting a YouTube / YT Music link.
4. **Customize** the title, subtitle, cover, theme, accent colour, player shape, corner radius, thumbnails, loop and shuffle. The live preview updates as you go.
5. **Publish** and copy the embed link.

The import step uses your normal Claude chat (Free or Pro), so it costs nothing extra.

## Add it to Notion

Type `/embed`, paste the link, click **Embed link**, then drag the block to about 460px tall. The widget adapts to the block's width.

To change a published playlist, open **Edit a playlist you already published** in the builder and paste the old link. Make your edits, publish again, and replace the link in Notion.

## Good to know

- **Ads.** Playback goes through YouTube's official embedded player, so YouTube decides whether an ad plays. This tool doesn't block ads, because that breaks YouTube's API terms. For no ads, be signed in to **YouTube Premium** in the same browser and don't block youtube.com cookies.
- **The video stays visible.** YouTube requires the embedded player to be visible and at least 200×200px, so the "artwork" area *is* the player. It shows a cover until you press play, then the video.
- **Unplayable songs.** Some uploads block embedding. The builder filters them out of searches and flags any that slip through. The widget skips them.
- **Link length.** Each song adds about 60–70 characters to the link. For playlists of 100+ songs, the data automatically moves after the `#` in the link.
- **Transparent corners.** In **Customize → Page it's embedded on**, pick **Dark page** if your Notion is in dark mode, or **Light page** for light mode. **Match device** works when Notion follows your computer's theme. Otherwise the browser may paint white behind the rounded corners.
- **Keyboard (widget).** Space plays or pauses. Shift + ← / → goes to the previous or next song.

## Files

```
index.html      builder page
widget.html     the embeddable player
css/builder.css builder styles
js/builder.js   builder logic (list import, YouTube Data API matching, editor, publish)
js/codec.js     packs/unpacks the playlist into the link (shared)
.nojekyll       tells GitHub Pages to serve files as-is
```
