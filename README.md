# MomentCut

AI-free automatic video highlight detection and clip extraction.

## Current browser MVP
- Upload a local video or paste a **direct downloadable video URL** using the clipboard button.
- Analyzes audio RMS energy and visual frame changes.
- Ranks candidate windows and automatically extracts MP4 clips.
- No captions, subtitles, AI APIs, or manual trimming.
- Processing runs locally in the browser using FFmpeg.wasm.

## Important limitations
- Platform page URLs (YouTube, Twitch, etc.) are not supported as direct video files. Use a legally obtained recording or a direct media URL with browser CORS access.
- Large/high-resolution files may exceed browser memory or take a long time. Native server-side FFmpeg is the next performance upgrade.
- Loudness, motion and scene changes are heuristics, not semantic understanding; the system cannot reliably know whether a moment is funny, meaningful or contextually important.
- FFmpeg.wasm and supporting libraries load from public CDNs, so an internet connection is required for first use.

## Run
Serve this folder over HTTP (not file://), for example:
`python3 -m http.server 8000`, then open http://localhost:8000.
