const $ = (id) => document.getElementById(id);
let sourceFile = null, clips = [], ffmpeg = null, busy = false, cancelRequested = false, objectUrls = [];

const log = (message, percent) => {
  $('progressText').textContent = message;
  $('log').textContent = message;
  if (percent !== undefined) {
    $('progressBar').style.width = Math.max(0, Math.min(100, percent)) + '%';
    $('percent').textContent = Math.round(percent) + '%';
  }
};
const show = (id, visible) => $(id).classList.toggle('hidden', !visible);
const formatTime = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
};
function releaseUrls() {
  objectUrls.forEach(URL.revokeObjectURL);
  objectUrls = [];
}
function clearResults() {
  releaseUrls();
  clips = [];
  $('clipGrid').replaceChildren();
  show('results', false);
}
function setFile(file) {
  if (!file || !file.type.startsWith('video/')) {
    alert('Choose a supported video file (MP4, MOV, WEBM or M4V).');
    return;
  }
  if (busy) return;
  sourceFile = file;
  clearResults();
  show('selectedFile', true);
  $('fileName').textContent = file.name;
  $('fileInfo').textContent = (file.size / 1024 / 1024).toFixed(1) + ' MB Â· Ready to analyze';
  $('analyzeBtn').disabled = false;
  $('pasteHint').textContent = 'Video ready. Choose your clip settings and start highlight extraction.';
}
$('chooseBtn').onclick = () => $('fileInput').click();
$('fileInput').onchange = (event) => setFile(event.target.files?.[0]);
$('removeBtn').onclick = () => {
  if (busy) return;
  sourceFile = null;
  $('fileInput').value = '';
  show('selectedFile', false);
  $('analyzeBtn').disabled = false;
  clearResults();
};
const dropzone = $('dropzone');
dropzone.ondragover = (event) => { event.preventDefault(); dropzone.classList.add('drag'); };
dropzone.ondragleave = () => dropzone.classList.remove('drag');
dropzone.ondrop = (event) => {
  event.preventDefault();
  dropzone.classList.remove('drag');
  setFile(event.dataTransfer.files?.[0]);
};
$('pasteBtn').onclick = async () => {
  try {
    const value = await navigator.clipboard.readText();
    if (!value.trim()) throw new Error('Clipboard is empty.');
    $('urlInput').value = value.trim();
    $('pasteHint').textContent = 'URL pasted. Select âLoad linkâ to validate and load the video.';
  } catch {
    $('pasteHint').textContent = 'Clipboard permission was blocked. Click the URL field and press Ctrl+V (or Cmd+V).';
    $('urlInput').focus();
  }
};
$('urlInput').addEventListener('paste', () => {
  setTimeout(() => { $('pasteHint').textContent = 'URL pasted. Select âLoad linkâ to validate and load the video.'; }, 0);
});
$('loadUrlBtn').onclick = async () => {
  const value = $('urlInput').value.trim();
  if (!value) return alert('Paste a direct video file URL first.');
  let url;
  try { url = new URL(value); } catch { return alert('Enter a valid URL.'); }
  if (!['http:', 'https:'].includes(url.protocol)) return alert('Only HTTP and HTTPS video URLs are supported.');
  $('loadUrlBtn').disabled = true;
  $('pasteHint').textContent = 'Checking the video URLâ¦';
  try {
    const response = await fetch(url.href, { method: 'GET', mode: 'cors' });
    if (!response.ok) throw new Error('The server returned HTTP ' + response.status + '.');
    const type = (response.headers.get('content-type') || '').split(';')[0].trim();
    if (!type.startsWith('video/') && type !== 'application/octet-stream') {
      throw new Error('This URL does not appear to point directly to a video file.');
    }
    const blob = await response.blob();
    if (!blob.size) throw new Error('The video file is empty.');
    const extension = type.includes('webm') ? 'webm' : type.includes('quicktime') ? 'mov' : type.includes('x-matroska') ? 'mkv' : 'mp4';
    setFile(new File([blob], 'pasted-video.' + extension, { type: type.startsWith('video/') ? type : 'video/mp4' }));
    $('pasteHint').textContent = 'Video loaded successfully. You can now start highlight extraction.';
  } catch (error) {
    $('pasteHint').textContent = error.message + ' The host must allow browser CORS access. YouTube and Twitch page URLs are not direct video files.';
  } finally {
    $('loadUrlBtn').disabled = false;
  }
};

function loadVideoMetadata(file) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const result = { duration: video.duration, width: video.videoWidth, height: video.videoHeight };
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      video.load();
      resolve(result);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The browser could not read this video. Try MP4 (H.264/AAC).'));
    };
    video.src = url;
  });
}
function audioActivity(buffer) {
  const channel = buffer.getChannelData(0);
  const sampleRate = buffer.sampleRate;
  const windowSize = Math.max(1, Math.floor(sampleRate * 2));
  const values = [];
  for (let start = 0; start < channel.length; start += windowSize) {
    let sum = 0, samples = 0;
    const end = Math.min(channel.length, start + windowSize);
    for (let i = start; i < end; i += 8) {
      sum += channel[i] * channel[i];
      samples++;
    }
    values.push(Math.sqrt(sum / Math.max(1, samples)));
  }
  return values;
}
function waitForSeek(video, time) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('The browser timed out while scanning a video frame.'));
    }, 12000);
    const cleanup = () => {
      clearTimeout(timeout);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };
    const onSeeked = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('A video frame could not be decoded.')); };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = time;
  });
}
async function visualActivity(file, duration) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  try {
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error('Unable to read video metadata for visual analysis.'));
      video.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 54;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas analysis is not available in this browser.');
    const previous = null;
    let prior = previous;
    const output = [];
    const total = Math.ceil(duration / 2);
    for (let index = 0; index < total; index++) {
      if (cancelRequested) throw new Error('Processing cancelled.');
      const time = Math.min(index * 2 + 0.1, Math.max(0, duration - 0.1));
      if (Math.abs(video.currentTime - time) > 0.02) await waitForSeek(video, time);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let difference = 0, count = 0;
      if (prior) {
        for (let p = 0; p < pixels.length; p += 24) {
          difference += Math.abs(pixels[p] - prior[p]) +
            Math.abs(pixels[p + 1] - prior[p + 1]) +
            Math.abs(pixels[p + 2] - prior[p + 2]);
          count += 3;
        }
      }
      output.push(count ? difference / (count * 255) : 0);
      prior = pixels;
      if (index % 5 === 0) {
        log('Scanning visual activity Â· ' + Math.min(index + 1, total) + '/' + total, 25 + ((index + 1) / total) * 22);
        await new Promise(requestAnimationFrame);
      }
    }
    return output;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
function normalize(values, length) {
  const list = Array.from({ length }, (_, index) => Number(values[index] || 0));
  const min = Math.min(...list), max = Math.max(...list);
  if (max - min < 1e-8) return list.map(() => 0);
  return list.map(value => (value - min) / (max - min));
}
function rankMoments(audio, visual, duration, requestedCount, clipLength, sensitivity) {
  const segmentCount = Math.max(audio.length, visual.length, Math.ceil(duration / 2));
  const a = normalize(audio, segmentCount);
  const v = normalize(visual, segmentCount);
  const weights = sensitivity === 'high' ? [0.5, 0.5] : sensitivity === 'strict' ? [0.82, 0.18] : [0.65, 0.35];
  const activity = a.map((value, index) => value * weights[0] + v[index] * weights[1]);
  const window = Math.max(1, Math.ceil(clipLength / 2));
  const candidates = [];
  for (let startIndex = 0; startIndex < activity.length; startIndex++) {
    const start = startIndex * 2;
    if (start + clipLength > duration + 0.05) break;
    let score = 0, count = 0;
    for (let i = startIndex; i < Math.min(activity.length, startIndex + window); i++) {
      score += activity[i];
      count++;
    }
    candidates.push({ start, duration: clipLength, score: score / Math.max(1, count) });
  }
  candidates.sort((left, right) => right.score - left.score);
  const chosen = [];
  for (const candidate of candidates) {
    const separated = chosen.every(item => {
      const overlap = Math.max(0, Math.min(item.start + clipLength, candidate.start + clipLength) - Math.max(item.start, candidate.start));
      return overlap / clipLength < 0.25;
    });
    if (separated) chosen.push(candidate);
    if (chosen.length >= requestedCount) break;
  }
  return chosen.sort((left, right) => left.start - right.start);
}
async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  log('Loading the local MP4 export engineâ¦', 52);
  const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
    import('https://esm.sh/@ffmpeg/ffmpeg@0.12.10'),
    import('https://esm.sh/@ffmpeg/util@0.12.2')
  ]);
  ffmpeg = new FFmpeg();
  ffmpeg.on('progress', ({ progress }) => {
    if (busy) log('Encoding video clipsâ¦', 60 + Math.max(0, Math.min(1, progress)) * 38);
  });
  const base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd';
  await ffmpeg.load({
    coreURL: await toBlobURL(base + '/ffmpeg-core.js', 'text/javascript'),
    wasmURL: await toBlobURL(base + '/ffmpeg-core.wasm', 'application/wasm')
  });
  return ffmpeg;
}
function renderClips() {
  releaseUrls();
  $('clipGrid').replaceChildren();
  clips.forEach((clip, index) => {
    const url = URL.createObjectURL(clip.blob);
    objectUrls.push(url);
    const card = document.createElement('article');
    card.className = 'clip-card';
    const video = document.createElement('video');
    video.src = url;
    video.controls = true;
    video.preload = 'metadata';
    const info = document.createElement('div');
    info.className = 'clip-info';
    const title = document.createElement('strong');
    title.textContent = 'Highlight ' + String(index + 1).padStart(2, '0');
    const details = document.createElement('p');
    details.textContent = formatTime(clip.start) + ' start Â· ' + Math.round(clip.score * 100) + '% activity score';
    const actions = document.createElement('div');
    actions.className = 'clip-actions';
    const preview = document.createElement('a');
    preview.href = url;
    preview.target = '_blank';
    preview.rel = 'noreferrer';
    preview.textContent = 'Open';
    const download = document.createElement('a');
    download.href = url;
    download.download = 'momentcut-highlight-' + String(index + 1).padStart(2, '0') + '.mp4';
    download.textContent = 'Download MP4';
    actions.append(preview, download);
    info.append(title, details, actions);
    card.append(video, info);
    $('clipGrid').append(card);
  });
}
async function processVideo() {
  if (!sourceFile || busy) return;
  busy = true;
  cancelRequested = false;
  show('cancelBtn', true);
  $('cancelBtn').disabled = false;
  $('cancelBtn').textContent = 'Cancel processing';
  $('analyzeBtn').disabled = true;
  $('analyzeBtn').querySelector('span').textContent = 'Processingâ¦';
  show('progressPanel', true);
  show('results', false);
  clearResults();
  try {
    log('Reading video metadataâ¦', 3);
    const metadata = await loadVideoMetadata(sourceFile);
    if (!Number.isFinite(metadata.duration) || metadata.duration < 8) {
      throw new Error('Video must be at least 8 seconds long.');
    }
    $('progressTitle').textContent = 'Analyzing your video';
    $('progressText').textContent = 'Preparing audio and visual analysisâ¦';
    let audio = [];
    try {
      log('Measuring audio energyâ¦', 10);
      const context = new AudioContext();
      try {
        const buffer = await sourceFile.arrayBuffer();
        const decoded = await context.decodeAudioData(buffer);
        audio = audioActivity(decoded);
      } finally {
        await context.close();
      }
    } catch (error) {
      console.warn('Audio analysis unavailable; continuing with visual activity.', error);
      log('Audio analysis unavailable. Continuing with visual activityâ¦', 22);
    }
    if (cancelRequested) throw new Error('Processing cancelled.');
    $('analyzeBtn').querySelector('span').textContent = 'Finding highlights…';
    const visual = await visualActivity(sourceFile, metadata.duration);
    if (cancelRequested) throw new Error('Processing cancelled.');
    log('Ranking the strongest candidate momentsâ¦', 49);
    const clipLength = Math.min(Number($('clipLength').value), Math.floor(metadata.duration));
    const moments = rankMoments(audio, visual, metadata.duration, Number($('clipCount').value), clipLength, $('sensitivity').value);
    if (!moments.length) throw new Error('No suitable clips found. Try a shorter clip length.');
    $('analyzeBtn').querySelector('span').textContent = 'Preparing clip cutter…';
    const engine = await getFFmpeg();
    if (cancelRequested) throw new Error('Processing cancelled.');
    const extension = (sourceFile.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '');
    inputName = 'momentcut-source.' + extension;
    await engine.writeFile(inputName, new Uint8Array(await sourceFile.arrayBuffer()));
    clips = [];
    for (let index = 0; index < moments.length; index++) {
      if (cancelRequested) throw new Error('Processing cancelled.');
      const moment = moments[index];
      const outputName = 'momentcut-' + (index + 1) + '.mp4';
      $('analyzeBtn').querySelector('span').textContent = 'Cutting clip ' + (index + 1) + ' of ' + moments.length + '…';
      log('Cutting highlight ' + (index + 1) + ' of ' + moments.length + 'â¦', 60 + (index / moments.length) * 35);
      const result = await engine.exec([
        '-ss', moment.start.toFixed(2), '-i', inputName, '-t', String(moment.duration),
        '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'ultrafast',
        '-crf', '24', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outputName
      ]);
      if (result !== 0) throw new Error('The video encoder failed while creating highlight ' + (index + 1) + '.');
      const output = await engine.readFile(outputName);
      clips.push({ blob: new Blob([output], { type: 'video/mp4' }), start: moment.start, score: moment.score });
      await engine.deleteFile(outputName);
    }
    await engine.deleteFile(inputName);
    renderClips();
    $('resultSummary').textContent = clips.length + ' separate clips Â· ' + sourceFile.name + ' Â· ' + metadata.width + 'Ã' + metadata.height;
    $('progressTitle').textContent = 'Highlights are ready';
    log('Finished. Preview or download each MP4, or download them all as a ZIP.', 100);
    show('results', true);
  } catch (error) {
    console.error(error);
    const message = error.message || String(error);
    log(message, 0);
    if (message !== 'Processing cancelled.') alert('MomentCut: ' + message);
  } finally {
    if (ffmpeg && inputName) { try { await ffmpeg.deleteFile(inputName); } catch {} }
    busy = false;
    $('analyzeBtn').disabled = false;
    $('analyzeBtn').querySelector('span').textContent = 'Find highlights & cut clips';
    show('cancelBtn', false);
  }
}
$('analyzeBtn').onclick = () => {
  if (busy) return;
  if (!sourceFile) {
    $('fileInput').click();
    return;
  }
  processVideo();
};
$('cancelBtn').onclick = () => {
  if (!busy) return;
  cancelRequested = true;
  $('cancelBtn').disabled = true;
  $('cancelBtn').textContent = 'Stoppingâ¦';
  log('Stopping after the current processing stepâ¦');
};
$('downloadAll').onclick = async () => {
  if (!clips.length) return;
  $('downloadAll').disabled = true;
  $('downloadAll').textContent = 'Preparing ZIPâ¦';
  try {
    const { default: JSZip } = await import('https://esm.sh/jszip@3.10.1');
    const zip = new JSZip();
    clips.forEach((clip, index) => zip.file('momentcut-highlight-' + String(index + 1).padStart(2, '0') + '.mp4', clip.blob));
    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'momentcut-highlights.zip';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (error) {
    alert('Could not create the ZIP: ' + (error.message || error));
  } finally {
    $('downloadAll').disabled = false;
    $('downloadAll').textContent = 'Download all (.zip)';
  }
};
