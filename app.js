// Flea Market Scanner v1.0
// Free Gemini-powered AR price scanner for flea markets

const VERSION = '1.0';
const GOLD_DEFAULT = 500;

let state = {
  apiKey: localStorage.getItem('gemini_api_key') || '',
  goldThreshold: parseInt(localStorage.getItem('gold_threshold') || GOLD_DEFAULT, 10),
  mode: 'table', // table | item | real
  stream: null,
  video: null,
  scanning: false,
  items: [], // {id, name, fullName, low, high, best, asking, why, box, elBox, elTag, gold}
  scanId: 0,
  lastScanTime: 0,
  models: [],
  currentModel: 'gemini-2.0-flash',
};

const $ = id => document.getElementById(id);

// Screens
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.add('hidden'));
  $(id).classList.remove('hidden');
}

function init() {
  $('open-camera').onclick = startCamera;
  $('scan-photo').onclick = () => $('photo-input').click();
  $('open-settings').onclick = openSettings;
  $('save-settings').onclick = saveSettings;
  $('back-from-settings').onclick = () => showScreen('start-screen');
  $('test-key').onclick = testKey;
  $('close-scan').onclick = stopCamera;
  $('gallery-btn').onclick = () => $('photo-input').click();
  $('photo-input').onchange = handlePhoto;
  $('mode-table').onclick = () => setMode('table');
  $('mode-item').onclick = () => setMode('item');
  $('mode-real').onclick = () => setMode('real');

  if (!state.apiKey) openSettings();
  else showScreen('start-screen');

  // Diagnostics toggle
  document.querySelector('.top-bar').onclick = toggleDiag;
}

function openSettings() {
  $('api-key').value = state.apiKey;
  $('gold-threshold').value = state.goldThreshold;
  showScreen('settings-screen');
}

function saveSettings() {
  state.apiKey = $('api-key').value.trim();
  state.goldThreshold = parseInt($('gold-threshold').value, 10) || GOLD_DEFAULT;
  localStorage.setItem('gemini_api_key', state.apiKey);
  localStorage.setItem('gold_threshold', state.goldThreshold);
  showScreen('start-screen');
}

async function testKey() {
  const key = $('api-key').value.trim();
  if (!key) return alert('Enter a key first');
  $('test-results').textContent = 'Testing...';
  try {
    const res = await callGemini(key, 'gemini-2.0-flash', [{ text: 'Say OK' }]);
    $('test-results').textContent = res ? '✓ Key works' : '✕ Failed';
  } catch (e) {
    $('test-results').textContent = '✕ ' + e.message;
  }
}

// Camera
async function startCamera() {
  if (!state.apiKey) return openSettings();
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    state.video = $('video');
    state.video.srcObject = state.stream;
    await state.video.play();
    showScreen('scanner-screen');
    state.scanning = true;
    loop();
    // Wake lock
    if ('wakeLock' in navigator) {
      try { await navigator.wakeLock.request('screen'); } catch {}
    }
  } catch (e) {
    alert('Camera permission needed: ' + e.message);
  }
}

function stopCamera() {
  state.scanning = false;
  if (state.stream) {
    state.stream.getTracks().forEach(t => t.stop());
    state.stream = null;
  }
  clearTags();
  showScreen('start-screen');
}

function setMode(m) {
  state.mode = m;
  $('mode-label').textContent = m === 'table' ? 'Table' : m === 'item' ? 'Item' : 'Real?';
  document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
  $(`mode-${m}`).classList.add('active');
  clearTags();
}

// Main loop for steady detection and scan
function loop() {
  if (!state.scanning) return;
  requestAnimationFrame(loop);
  // Simple: scan every 3-4s if steady enough (placeholder for full tracking)
  const now = Date.now();
  if (now - state.lastScanTime > 3500 && state.mode === 'table') {
    captureAndScan();
  }
}

async function captureAndScan() {
  if (!state.video || state.video.readyState < 2) return;
  state.lastScanTime = Date.now();
  const canvas = document.createElement('canvas');
  const max = 1280;
  const vw = state.video.videoWidth, vh = state.video.videoHeight;
  const scale = Math.min(1, max / Math.max(vw, vh));
  canvas.width = Math.round(vw * scale);
  canvas.height = Math.round(vh * scale);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(state.video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
  const base64 = await blobToBase64(blob);
  scanFrame(base64, canvas.width, canvas.height);
}

function blobToBase64(blob) {
  return new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result.split(',')[1]);
    r.readAsDataURL(blob);
  });
}

async function scanFrame(base64, w, h) {
  const myId = ++state.scanId;
  setStatus('Scanning...', true);
  try {
    const prompt = `Analyze this flea market / garage sale photo. List every distinct purchasable item (up to 25). For each return ONLY a JSON array of objects with:
- box_2d: [ymin, xmin, ymax, xmax] normalized 0-1000
- short: 1-3 word name
- name: fuller name
- low: lowest realistic eBay resale USD
- high: highest realistic eBay resale USD
- best: single best estimate USD (integer)
- asking: readable asking price sticker if any, else null
- why: one line reason if best >= 100, else ""

Return ONLY the JSON array. No markdown.`;

    const parts = [
      { inline_data: { mime_type: 'image/jpeg', data: base64 } },
      { text: prompt }
    ];

    const text = await callGemini(state.apiKey, state.currentModel, parts, true);
    if (myId !== state.scanId) return; // stale
    const items = parseItems(text);
    renderTags(items, w, h);
    setStatus(`${items.length} items found`, false);
  } catch (e) {
    console.error(e);
    setStatus('Scan failed. Retrying...', false);
  }
}

function parseItems(text) {
  try {
    const json = text.match(/\[.*\]/s)?.[0] || text;
    const arr = JSON.parse(json);
    return arr.map((it, i) => ({
      id: Date.now() + i,
      short: it.short || it.name?.split(' ')[0] || 'Item',
      name: it.name || it.short || 'Item',
      low: it.low || 0,
      high: it.high || 0,
      best: it.best || Math.round(((it.low||0)+(it.high||0))/2),
      asking: it.asking,
      why: it.why || '',
      box: it.box_2d || [0,0,100,100]
    })).filter(it => it.best > 0);
  } catch (e) {
    console.warn('Parse fail', e, text);
    return [];
  }
}

function renderTags(items, imgW, imgH) {
  clearTags();
  const container = $('tags-container');
  const video = state.video;
  const rect = video.getBoundingClientRect();
  // Map video pixels to screen (account for object-fit cover)
  items.forEach(it => {
    const [ymin, xmin, ymax, xmax] = it.box.map(v => v / 1000);
    const x = xmin * imgW, y = ymin * imgH, bw = (xmax - xmin) * imgW, bh = (ymax - ymin) * imgH;
    // Simple mapping (assumes cover)
    const scaleX = rect.width / imgW;
    const scaleY = rect.height / imgH;
    const left = x * scaleX;
    const top = y * scaleY;
    const width = bw * scaleX;
    const height = bh * scaleY;

    const isGold = it.best >= state.goldThreshold;
    const box = document.createElement('div');
    box.className = 'box' + (isGold ? ' gold' : '');
    box.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:${height}px;`;
    box.dataset.id = it.id;

    const tag = document.createElement('div');
    tag.className = 'tag' + (isGold ? ' gold' : '');
    tag.textContent = isGold ? `CHECK THIS · $${it.best.toLocaleString()}` : `$${it.best.toLocaleString()}`;
    tag.style.cssText = `left:${left}px;top:${Math.max(60, top - 32)}px;`;
    tag.dataset.id = it.id;

    container.appendChild(box);
    container.appendChild(tag);

    it.elBox = box;
    it.elTag = tag;
    state.items.push(it);

    const open = () => openCard(it);
    box.onclick = open;
    tag.onclick = open;
  });
  updateCount();
}

function clearTags() {
  $('tags-container').innerHTML = '';
  state.items = [];
  updateCount();
}

function updateCount() {
  const gold = state.items.filter(i => i.best >= state.goldThreshold).length;
  $('item-count').textContent = `${state.items.length} items${gold ? ` · ${gold} to check` : ''}`;
}

function openCard(it) {
  const card = $('item-card');
  card.innerHTML = `
    <h3>${it.name}</h3>
    <p><strong>Worth ~$${it.best.toLocaleString()}</strong>${it.asking ? ` · asking $${it.asking}` : ''}</p>
    ${it.why ? `<p class="why">${it.why}</p>` : ''}
    <p class="ebay">eBay search: <a href="https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(it.name)}&LH_Sold=1&LH_Complete=1" target="_blank" rel="noopener">see sold ↗</a></p>
    <button onclick="alert('Inspect mode coming in next update')">Inspect: real or fake?</button>
    <button onclick="document.getElementById('item-card').classList.remove('open')">Close</button>
  `;
  card.classList.add('open');
  // Pause scanning while card open
  state.scanning = false;
  card.querySelector('button:last-child').onclick = () => {
    card.classList.remove('open');
    state.scanning = true;
  };
}

// Photo upload
async function handlePhoto(e) {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  // For simplicity, show on video element temporarily or draw on overlay
  // Full photo mode would replace video with image
  alert('Photo scan: full support in progress. Use camera for now.');
  // TODO: implement still image scanning same as frame
}

function setStatus(msg, working) {
  $('status-msg').textContent = msg;
  $('status-dot').classList.toggle('working', working);
}

function toggleDiag() {
  const d = $('diagnostics');
  d.classList.toggle('hidden');
  if (!d.classList.contains('hidden')) {
    d.textContent = `v${VERSION} · model: ${state.currentModel} · items: ${state.items.length}`;
  }
}

// Gemini REST
async function callGemini(key, model, parts, stream = false) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const body = {
    contents: [{ parts }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gemini ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

// Visibility / resume
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    // pause
  } else if (state.scanning && state.stream) {
    state.video.play().catch(() => {});
  }
});

init();
