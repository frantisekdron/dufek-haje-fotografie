const el = id => document.getElementById(id);
const config = window.galleryConfig;
const api = config.api;
const allLink = document.getElementById('download-all');
document.title = config.title + ' · Schválení fotografií';
document.querySelector('.location').textContent = config.title;
const encoder = new TextEncoder();
const secret = new URLSearchParams(location.hash.slice(1)).get('k') || '';
const cache = new Map();
const visualAssets = new Set();
const thumbnails = new Map();
const collectionButtons = document.querySelectorAll('[data-collection]');
const lastSelected = new Map();
const collectionOf = entry => entry.collection || 'fotografie';
const shownNumber = entry => entry.displayNumber || entry.id;
const inCollection = name => manifest.photos.filter(entry => collectionOf(entry) === name);
const stateNames = { new: 'Přijato', done: 'Hotovo', question: 'K upřesnění', approved: 'Schváleno' };
const draftKey = 'foto-upravy:' + config.slug + ':' + location.pathname + ':draft';
let mediaKey, token, manifest, active, version, pendingId;
let draftPoints = [], highlighted = null, selecting = false, loading = false, sending = false;
let records = [], notesReady = false, notesError = false, notesRequest = 0, refreshing = false;
let drafts = {};

const latest = entry => entry.versions.at(-1)?.revision ?? 0;
const versionName = number => number === 0 ? 'Originál' : 'Verze ' + number;
const slideKey = (id, number) => id + '@' + number;
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const approved = (id, number) => records.some(note => note.photo === id && note.revision === number && note.state === 'approved');

function message(text, error = false) {
  el('notice').classList.toggle('error', error);
  el('notice').textContent = text;
}

async function mediaAsset(file) {
  if (!cache.has(file)) {
    const request = (async () => {
      const directory = visualAssets.has(file) ? 'vizualizace/' : 'media/';
      const response = await fetch(directory + encodeURIComponent(file));
      if (!response.ok) throw Error('Soubor se nepodařilo načíst.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: encoder.encode(file) }, mediaKey, bytes.subarray(12));
      const blob = new Blob([clear], { type: file.startsWith('png-') ? 'image/png' : 'image/jpeg' });
      return { blob, url: URL.createObjectURL(blob) };
    })();
    cache.set(file, request);
    request.catch(() => cache.delete(file));
  }
  return cache.get(file);
}
const photo = async file => (await mediaAsset(file)).url;

async function unlockDownloadAll() {
  if (!config.downloadAllFile) return;
  const file = config.downloadAllFile;
  const response = await fetch('media/' + encodeURIComponent(file));
  if (!response.ok) throw Error('Odkaz ke stažení není dostupný.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: encoder.encode(file) }, mediaKey, bytes.subarray(12));
  const { url } = JSON.parse(new TextDecoder().decode(clear));
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.hostname !== 'mab.to') throw Error('Neplatný odkaz ke stažení.');
  allLink.href = target.href;
  allLink.target = '_blank';
  allLink.rel = 'noopener noreferrer';
  allLink.removeAttribute('aria-disabled');
  allLink.textContent = config.downloadLabel || 'Stáhnout vše';
}

async function notesAPI(body) {
  const headers = { Authorization: 'Bearer ' + token };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(api, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error('Připomínky se nepodařilo spojit se studiem.');
  return response.json();
}

function split(value) {
  const position = Math.max(0, Math.min(100, Math.round(value)));
  el('figure').style.setProperty('--split', position + '%');
  el('split').value = position;
  el('split').setAttribute('aria-valuetext', position + ' procent původní fotografie');
  el('leftTag').hidden = version === 0 || position < 8;
  el('rightTag').hidden = version === 0 || position > 92;
}

function relative(event) {
  const rect = el('figure').getBoundingClientRect();
  const norm = (value, size) => Math.max(0, Math.min(1000, Math.round(1000 * value / size)));
  return { x: norm(event.clientX - rect.left, rect.width), y: norm(event.clientY - rect.top, rect.height) };
}

el('split').addEventListener('input', event => split(event.target.value));
el('split').addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  event.currentTarget.focus({ preventScroll: true });
  event.currentTarget.setPointerCapture(event.pointerId);
  split(relative(event).x / 10);
});
el('split').addEventListener('pointermove', event => {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) split(relative(event).x / 10);
});

function saveDraft() {
  if (!active) return;
  const text = el('text').value;
  const key = slideKey(active.id, version);
  if (text || draftPoints.length) drafts[key] = { text, points: draftPoints, id: pendingId };
  else delete drafts[key];
  try { localStorage.setItem(draftKey, JSON.stringify(drafts)); } catch {}
}

function numberedPoints(revision = version) {
  return records.filter(note => note.photo === active.id && note.revision === revision && note.point)
    .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

function drawPoints() {
  const saved = numberedPoints();
  const points = [...saved, ...draftPoints];
  el('markers').replaceChildren(...points.map((entry, index) => {
    const marker = document.createElement('span');
    marker.className = 'marker';
    marker.classList.toggle('saved', index < saved.length);
    marker.classList.toggle('selected', entry.id === highlighted);
    marker.style.left = entry.point.x / 10 + '%';
    marker.style.top = entry.point.y / 10 + '%';
    marker.textContent = index + 1;
    return marker;
  }));
}

function updatePointLabels() {
  const offset = numberedPoints().length;
  for (const [index, badge] of Array.from(el('point-drafts').querySelectorAll('.point-badge')).entries()) {
    badge.textContent = offset + index + 1;
  }
  el('submit-label').textContent = draftPoints.length + Number(Boolean(el('text').value.trim())) > 1
    ? 'Odeslat připomínky' : 'Odeslat připomínku';
  drawPoints();
}

function renderPointDrafts(focusId) {
  const fields = draftPoints.map((entry, index) => {
    const item = document.createElement('section');
    item.className = 'point-draft';
    const header = document.createElement('header');
    const label = document.createElement('label');
    const badge = document.createElement('span');
    badge.className = 'point-badge';
    label.append('Bod ', badge);
    const field = document.createElement('textarea');
    field.id = 'point-text-' + index;
    field.rows = 2;
    field.maxLength = 1600;
    field.placeholder = 'Co na tomto místě upravit?';
    field.value = entry.text;
    label.htmlFor = field.id;
    field.addEventListener('focus', () => { highlighted = entry.id; drawPoints(); });
    field.addEventListener('input', () => {
      if (entry.attempted) {
        entry.id = crypto.randomUUID();
        entry.attempted = false;
        highlighted = entry.id;
        drawPoints();
      }
      entry.text = field.value;
      saveDraft();
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.textContent = 'Odebrat bod';
    remove.onclick = () => {
      draftPoints = draftPoints.filter(draft => draft !== entry);
      highlighted = null;
      saveDraft();
      renderPointDrafts();
      el('point').focus();
    };
    header.append(label, remove);
    item.append(header, field);
    return item;
  });
  el('point-drafts').replaceChildren(...fields);
  updatePointLabels();
  syncControls();
  if (focusId) {
    const i = draftPoints.findIndex(entry => entry.id === focusId);
    el('point-text-' + i)?.focus();
  }
}

function selectionMode(enabled) {
  selecting = enabled;
  el('point').setAttribute('aria-pressed', String(enabled));
  el('point-label').textContent = enabled ? 'Klikněte do fotky · Zrušit' : 'Přidat bod do fotky';
  el('pick').hidden = !enabled;
  el('split').disabled = enabled;
}

function pick(point) {
  const id = crypto.randomUUID();
  draftPoints.push({ id, point, text: '' });
  highlighted = id;
  selectionMode(false);
  saveDraft();
  renderPointDrafts(id);
}

el('point').addEventListener('click', () => {
  selectionMode(!selecting);
  if (selecting) {
    el('figure').scrollIntoView({ block: 'nearest' });
    el('pick').focus({ preventScroll: true });
  }
});
el('pick').addEventListener('click', event => pick(event.detail ? relative(event) : { x: 500, y: 500 }));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && selecting) {
    selectionMode(false);
    el('point').focus();
  }
});
el('text').addEventListener('input', () => { pendingId = null; saveDraft(); updatePointLabels(); });

function row(note) {
  const item = document.createElement('article');
  item.className = 'note';
  const body = document.createElement('p');
  body.textContent = note.text;
  body.classList.toggle('approved', note.state === 'approved');
  const info = document.createElement('small');
  const stamp = new Date(note.created).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  info.textContent = (stateNames[note.state] || 'Přijato') + ' · ' + versionName(note.version ?? note.revision) + ' · ' + stamp;
  item.append(body, info);
  if (note.point) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-action';
    const number = numberedPoints(note.revision).findIndex(entry => entry.id === note.id) + 1;
    button.textContent = 'Ukázat bod ' + number;
    button.onclick = async () => {
      if (await showSlide(active, note.revision)) {
        highlighted = note.id;
        drawPoints();
        el('figure').scrollIntoView({ block: 'nearest' });
      }
    };
    item.append(button);
  }
  if (note.answer) {
    const answer = document.createElement('p');
    answer.className = 'answer';
    answer.textContent = 'Studio · ' + note.answer;
    item.append(answer);
  }
  return item;
}

function syncControls() {
  if (!active) return;
  const locked = loading || sending;
  const accepted = approved(active.id, version);
  const entries = inCollection(collectionOf(active));
  el('previous').disabled = locked || entries[0].id === active.id;
  el('next').disabled = locked || entries.at(-1).id === active.id;
  for (const button of collectionButtons) button.disabled = locked;
  for (const id of ['submit', 'text', 'point', 'versions', 'unapprove']) el(id).disabled = locked;
  for (const field of el('point-drafts').querySelectorAll('textarea, button')) field.disabled = locked;
  el('approve').disabled = locked || !notesReady || accepted;
  el('approve').setAttribute('aria-pressed', String(accepted));
  el('approve-label').textContent = accepted ? 'OK · Schváleno'
    : collectionOf(active) === 'vizualizace' ? 'OK · Schválit vizualizaci' : 'OK · Schválit fotku';
  el('unapprove').hidden = !accepted || !notesReady;
}

function showRecords() {
  if (!active) return;
  const notes = records.filter(note => note.photo === active.id);
  if (notes.length) {
    el('notes').replaceChildren(...notes.map(row));
  } else {
    const blank = document.createElement('p');
    blank.textContent = notesReady ? 'Zatím tu žádné nejsou.' : notesError ? 'Přehled se nepodařilo načíst.' : 'Načítám…';
    el('notes').replaceChildren(blank);
  }
  let total = 0;
  for (const entry of manifest.photos) {
    const { button, mark } = thumbnails.get(entry.id);
    const accepted = approved(entry.id, latest(entry));
    mark.hidden = !accepted;
    if (collectionOf(entry) === collectionOf(active)) total += Number(accepted);
    const label = collectionOf(entry) === 'vizualizace' ? 'Porovnat a připomínkovat · ' + entry.title : entry.title;
    button.setAttribute('aria-label', label + ' · ' + shownNumber(entry) + (accepted ? ' · schváleno' : ''));
  }
  el('progress').hidden = !notesReady;
  el('progress').textContent = total + ' z ' + inCollection(collectionOf(active)).length + ' schváleno';
  el('retry').hidden = !notesError;
  updatePointLabels();
  syncControls();
}

async function loadNotes() {
  const request = ++notesRequest;
  try {
    const data = await notesAPI();
    if (request !== notesRequest) return;
    records = data.notes.map(note => ({ ...note, photo: note.photo || manifest.defaultPhoto }));
    notesReady = true;
    notesError = false;
  } catch {
    if (request !== notesRequest) return;
    notesReady = false;
    notesError = true;
  }
  showRecords();
}
el('retry').addEventListener('click', loadNotes);

async function setApproval(accept, fromText = false) {
  if (loading || sending || !notesReady) {
    if (!notesReady) message('Schválení teď nelze ověřit. Zkuste načíst přehled znovu.', true);
    return;
  }
  sending = true;
  syncControls();
  const body = { action: accept ? 'approve' : 'unapprove', photo: active.id, revision: version };
  try {
    const result = await notesAPI(body);
    if (accept && (result.note?.state !== 'approved' || result.note.photo !== body.photo || result.note.revision !== body.revision)) throw Error();
    if (!accept && result.approved !== false) throw Error();
    records = records.filter(note => note.state !== 'approved' || note.photo !== body.photo || note.revision !== body.revision);
    if (accept) records.unshift(result.note);
    if (fromText) {
      el('text').value = '';
      pendingId = null;
      highlighted = null;
      selectionMode(false);
      saveDraft();
    }
    message(accept ? 'OK bylo uloženo k této fotce.' : 'Schválení bylo zrušeno.');
    await loadNotes();
  } catch { message('Změnu schválení se nepodařilo potvrdit. Zkuste to znovu.', true); }
  finally { sending = false; syncControls(); }
}
el('approve').onclick = () => setApproval(true);
el('unapprove').onclick = () => setApproval(false);

el('form').addEventListener('submit', async event => {
  event.preventDefault();
  const text = el('text').value.trim();
  if (loading || sending) return;
  selectionMode(false);
  if (!text && !draftPoints.length) {
    message('Napište připomínku nebo přidejte bod do fotky.', true);
    return;
  }
  const empty = draftPoints.find(entry => !entry.text.trim());
  if (empty) {
    const index = draftPoints.indexOf(empty);
    message('K bodu ' + (numberedPoints().length + index + 1) + ' doplňte připomínku nebo ho odeberte.', true);
    el('point-text-' + index).focus();
    return;
  }
  const confirm = /^ok[.!]?$/i.test(text);
  if (confirm && !draftPoints.length) { await setApproval(true, true); return; }
  if (confirm) {
    message('OK schvaluje celou fotku. Nejdřív odešlete připomínky k bodům.', true);
    el('text').focus();
    return;
  }
  if (text) pendingId ||= crypto.randomUUID();
  const entries = draftPoints.map(entry => ({ ...entry, text: entry.text.trim() }));
  if (text) entries.push({ id: pendingId, text, point: null });
  sending = true;
  syncControls();
  message('Odesílám…');
  let accepted = 0;
  for (const entry of entries) {
    const draft = draftPoints.find(draft => draft.id === entry.id);
    if (draft) draft.attempted = true;
    saveDraft();
    try {
      const body = { action: 'add', id: entry.id, photo: active.id, revision: version, text: entry.text, point: entry.point };
      const result = await notesAPI(body);
      if (result.note?.id !== body.id || result.note.photo !== body.photo) throw Error('Chybí potvrzení.');
      records = [result.note, ...records.filter(note => note.id !== entry.id)];
      if (draft) draftPoints = draftPoints.filter(item => item !== draft);
      else { el('text').value = ''; pendingId = null; }
      accepted++;
      saveDraft();
    } catch {}
  }
  highlighted = null;
  sending = false;
  renderPointDrafts();
  showRecords();
  if (accepted === entries.length) {
    message(accepted === 1 ? 'Připomínka byla přijata ke zpracování.' : 'Všechny připomínky byly přijaty ke zpracování.');
  } else {
    message('Potvrzeno ' + accepted + ' z ' + entries.length + '. Zbývající připomínky jsou tu k opakovanému odeslání.', true);
  }
  await loadNotes();
});

function buildThumbnails() {
  for (const entry of inCollection('fotografie')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thumb';
    const img = new Image();
    img.alt = '';
    const title = document.createElement('span');
    title.textContent = shownNumber(entry) + ' · ' + entry.title;
    const mark = document.createElement('span');
    mark.textContent = 'OK';
    mark.className = 'approved-mark';
    mark.hidden = true;
    button.append(img, title, mark);
    button.addEventListener('click', () => showSlide(entry));
    thumbnails.set(entry.id, { button, mark });
    el('thumbnails').append(button);
    photo(entry.thumbnail).then(url => { img.src = url; }).catch(() => {});
  }
}

function saveDownload(url, name) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

function bindDownload(button, task) {
  button.addEventListener('click', async () => {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Připravuji stažení…';
    const status = el('visuals-status');
    status.textContent = '';
    try {
      await task();
    } catch {
      status.textContent = 'Stažení se nepodařilo. Zkuste to prosím znovu.';
    } finally {
      button.textContent = label;
      button.disabled = false;
    }
  });
}

function scrollToVisuals() {
  el('vizualizace').scrollIntoView({ block: 'start' });
  el('visuals-heading').focus({ preventScroll: true });
}

function buildVisuals() {
  const zip = manifest.visualsZip;
  for (const part of zip.parts) visualAssets.add(part.file);
  for (const entry of inCollection('vizualizace')) {
    const node = el('visual-card').content.cloneNode(true);
    const card = node.querySelector('article');
    card.dataset.camera = entry.camera;
    const title = card.querySelector('h3');
    title.textContent = entry.title;
    title.id = 'visual-' + entry.camera;
    card.setAttribute('aria-labelledby', title.id);
    const revision = entry.versions.at(-1);
    const image = card.querySelector('img');
    photo(revision.image).then(url => { image.src = url; }).catch(() => { image.alt = entry.title; });
    const review = card.querySelector('.visual-review');
    thumbnails.set(entry.id, { button: review, mark: card.querySelector('.visual-approved') });
    review.onclick = async () => {
      if (await showSlide(entry)) {
        el('workspace').scrollIntoView({ block: 'start' });
        el('photo-title').focus({ preventScroll: true });
      }
    };
    bindDownload(card.querySelector('.get-png'), async () => saveDownload(await photo(entry.cleanDownload), entry.cleanName));
    bindDownload(card.querySelector('.get-jpg'), async () => saveDownload(await photo(revision.download), entry.fileName));
    el('visuals-grid').append(node);
  }
  const fromBase64 = string => Uint8Array.from(atob(string), char => char.charCodeAt(0));
  bindDownload(el('visuals-zip'), async () => {
    const pieces = await Promise.all(zip.parts.map(async part => [fromBase64(part.header), (await mediaAsset(part.file)).blob]));
    const blob = new Blob([...pieces.flat(), fromBase64(zip.footer)], { type: 'application/zip' });
    if (blob.size !== zip.bytes) throw Error('Neúplný ZIP.');
    const url = URL.createObjectURL(blob);
    saveDownload(url, zip.fileName);
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  });
  el('jump-visuals').onclick = scrollToVisuals;
}

function markActive() {
  const group = collectionOf(active);
  const entries = inCollection(group);
  lastSelected.set(group, active.id);
  el('metro-dalsi').hidden = active.id !== 'POI-METRO';
  el('photo-title').textContent = active.title;
  el('photo-number').textContent = group === 'vizualizace'
    ? shownNumber(active) + ' · Možný budoucí stav podle studie · DJI ' + active.camera
    : 'Snímek ' + shownNumber(active) + ' z ' + entries.length;
  for (const switcher of collectionButtons) switcher.setAttribute('aria-pressed', String(switcher.dataset.collection === group));
  for (const entry of manifest.photos) {
    const { button } = thumbnails.get(entry.id);
    if (entry.id === active.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  if (group !== 'fotografie') return;
  const strip = el('thumbnails'), button = thumbnails.get(active.id).button;
  const buttonBox = button.getBoundingClientRect(), stripBox = strip.getBoundingClientRect();
  if (buttonBox.left < stripBox.left || buttonBox.right > stripBox.right) {
    strip.scrollLeft += buttonBox.left - stripBox.left - (stripBox.width - buttonBox.width) / 2;
  }
}

function setVersions() {
  const before = collectionOf(active) === 'vizualizace' ? 'Současný stav' : 'Originál';
  const options = [new Option(before, '0'), ...active.versions.map(v => new Option(v.label || versionName(v.revision), String(v.revision)))];
  el('versions').replaceChildren(...options);
  el('versions').hidden = options.length === 1;
  el('version').hidden = options.length > 1;
  el('version').textContent = versionName(version);
  el('versions').value = String(version);
}

async function decode(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

async function showSlide(selection, number) {
  if (!selection || loading || sending) return false;
  const entry = manifest.photos.find(photo => photo.id === selection.id);
  number ??= latest(entry);
  if (active?.id === entry.id && version === number) return true;
  loading = true;
  syncControls();
  el('figure').setAttribute('aria-busy', 'true');
  try {
    const before = await photo(entry.before);
    const afterFile = entry.versions.find(v => v.revision === number)?.image;
    if (number !== 0 && !afterFile) throw Error();
    const after = afterFile ? await photo(afterFile) : before;
    const [base] = await Promise.all([decode(before), ...(afterFile ? [decode(after)] : [])]);
    active = entry;
    version = number;
    const draft = drafts[slideKey(active.id, version)];
    el('text').value = draft?.text || '';
    draftPoints = draft?.points || (draft?.point ? [{
      id: draft.id || crypto.randomUUID(), text: draft.text || '', point: draft.point
    }] : []);
    if (draft?.point && !draft?.points) el('text').value = '';
    pendingId = draft?.point && !draft?.points ? null : draft?.id || null;
    highlighted = null;
    const visualization = collectionOf(entry) === 'vizualizace';
    el('leftTag').textContent = entry.presentation === 'oznacene-okoli' ? 'Bez popisků' : (visualization ? 'Současný stav' : 'Před');
    el('rightTag').textContent = entry.presentation === 'oznacene-okoli' ? 'Označená místa' : (visualization ? 'Podle studie' : 'Po');
    el('before').src = before;
    el('before').alt = active.title + (visualization ? ' · současný stav' : ' · před úpravou');
    el('before').hidden = !afterFile;
    el('after').src = after;
    el('after').alt = active.title + (afterFile ? (visualization ? ' · možný budoucí stav' : ' · po úpravě') : ' · originál');
    el('figure').style.aspectRatio = base.naturalWidth + ' / ' + base.naturalHeight;
    el('split').hidden = el('divider').hidden = !afterFile;
    el('compare-help').textContent = afterFile ? 'Posuňte čáru pro porovnání.' : 'Zobrazen je originál.';
    el('download').href = after;
    el('download').dataset.file = afterFile ? (entry.versions.find(v => v.revision === number).download || afterFile) : (entry.beforeDownload || entry.before);
    el('download').download = number === latest(entry) && entry.fileName
      ? entry.fileName : config.slug + '-' + shownNumber(entry) + (afterFile ? '-v' + number : '-original') + '.jpg';
    el('download').hidden = false;
    el('access').hidden = true;
    el('gallery-nav').hidden = el('workspace').hidden = false;
    el('vizualizace').hidden = false;
    selectionMode(false);
    split(entry.presentation === 'oznacene-okoli' ? 0 : 33);
    markActive();
    setVersions();
    renderPointDrafts();
    message('');
    showRecords();
    return true;
  } catch {
    if (active) {
      el('versions').value = String(version);
      message('Fotografii se nepodařilo načíst. Zkuste ji vybrat znovu.', true);
    }
    return false;
  } finally {
    loading = false;
    syncControls();
    el('figure').setAttribute('aria-busy', 'false');
  }
}

function move(delta) {
  const entries = inCollection(collectionOf(active));
  const i = entries.findIndex(entry => entry.id === active.id);
  showSlide(entries[i + delta]);
}
for (const button of collectionButtons) {
  button.onclick = () => {
    const group = button.dataset.collection;
    if (active && group === collectionOf(active)) return;
    const entries = inCollection(group);
    showSlide(entries.find(entry => entry.id === lastSelected.get(group)) || entries[0]);
  };
}
el('previous').onclick = () => move(-1);
el('next').onclick = () => move(1);
el('versions').onchange = event => showSlide(active, Number(event.target.value));

async function loadManifest() {
  const response = await fetch('revize.json?t=' + Date.now(), { cache: 'no-store' });
  if (!response.ok) throw Error();
  return response.json();
}

async function refresh() {
  if (refreshing || document.hidden || !active) return;
  refreshing = true;
  try {
    const nextManifest = await loadManifest();
    if (loading || sending) return;
    const entry = nextManifest.photos.find(photo => photo.id === active.id);
    if (entry && latest(entry) > latest(active)) {
      const autoOpen = version === latest(active) && !el('text').value.trim() && !draftPoints.length;
      manifest = nextManifest;
      active = entry;
      setVersions();
      if (autoOpen) await showSlide(entry, latest(entry));
    } else {
      manifest = nextManifest;
    }
    await loadNotes();
  } catch {} finally { refreshing = false; }
}

async function start() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    el('access').textContent = 'Fotografie se otevírají přes celý sdílený odkaz.';
    return;
  }
  try {
    const bytes = Uint8Array.from(atob(secret.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
    mediaKey = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
    token = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('review:' + secret))));
    await unlockDownloadAll().catch(() => { allLink.textContent = 'Odkaz ke stažení není dostupný'; });
    const shareSigningKey = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    for (const link of el('metro-dalsi').querySelectorAll('[data-pohled]')) {
      const kind = link.dataset.pohled;
      const signature = await crypto.subtle.sign('HMAC', shareSigningKey, encoder.encode('dufek-haje/metro-samostatne/v1/' + kind));
      link.href = 'metro/' + kind + '/#k=' + b64(new Uint8Array(signature));
    }
    manifest = await loadManifest();
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey));
      drafts = saved || {};
    } catch {}
    buildThumbnails();
    buildVisuals();
    el('download').addEventListener('click', async event => {
      event.preventDefault();
      const file = el('download').dataset.file;
      const name = el('download').download;
      try {
        saveDownload(await photo(file), name);
      } catch { message('JPG se nepodařilo stáhnout. Zkuste to znovu.', true); }
    });
    const requested = new URLSearchParams(location.search).get('foto');
    const entry = inCollection('fotografie').find(photo => shownNumber(photo) === requested)
      || manifest.photos.find(photo => photo.id === manifest.defaultPhoto);
    el('jump-metro').onclick = () => showSlide(manifest.photos.find(photo => photo.id === 'POI-METRO'));
    if (!await showSlide(entry)) throw Error();
    if (new URLSearchParams(location.search).get('sekce') === 'vizualizace') scrollToVisuals();
    await loadNotes();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    setInterval(refresh, 60000);
  } catch {
    el('access').textContent = 'Galerii se nepodařilo otevřít. Zkontrolujte celý odkaz a zkuste stránku znovu načíst.';
  }
}
start();
