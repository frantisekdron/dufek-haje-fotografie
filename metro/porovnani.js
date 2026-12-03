const config = JSON.parse(document.getElementById('settings').textContent);
const el = id => document.getElementById(id);
const urls = new Map();
let active = 'current';
let selection = 0;
let key;

function announce(message) {
  el('status').textContent = message;
  el('status').hidden = !message;
}

function asset(name, local = false) {
  if (!urls.has(name)) {
    const loading = (async () => {
      const request = await fetch((local ? './' : config.base) + encodeURIComponent(name), { referrerPolicy: 'no-referrer' });
      if (!request.ok) throw Error();
      const bytes = new Uint8Array(await request.arrayBuffer());
      const clear = await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: new TextEncoder().encode(name)
      }, key, bytes.subarray(12));
      return URL.createObjectURL(new Blob([clear], { type: 'image/jpeg' }));
    })();
    urls.set(name, loading);
    loading.catch(() => urls.delete(name));
  }
  return urls.get(name);
}

async function show(mode) {
  const mySelection = ++selection;
  active = mode;
  const source = mode === 'before';
  const chosen = config[mode];
  const photo = el('photo');
  const download = el('download');
  download.hidden = true;
  download.removeAttribute('href');
  el('marked').setAttribute('aria-pressed', String(!source));
  el('original').setAttribute('aria-pressed', String(source));
  announce('Načítám fotografii…');
  const address = new URL(location.href);
  if (source) address.searchParams.set('original', '1');
  else address.searchParams.delete('original');
  history.replaceState(null, '', address);
  try {
    const preview = await asset(chosen.preview);
    const probe = new Image();
    probe.src = preview;
    await probe.decode();
    if (selection !== mySelection) return;
    photo.src = preview;
    photo.alt = source ? config.orig_alt : config.alt;
    photo.width = config.width;
    photo.height = config.height;
    photo.hidden = false;
    el('controls').hidden = false;
    el('caption').hidden = source;
    announce('Připravuji JPG v plném rozlišení…');
    const full = await asset(chosen.full, chosen.local);
    if (selection !== mySelection) return;
    download.href = full;
    download.download = source ? config.source_file : config.file;
    download.textContent = source ? 'Stáhnout původní JPG ↓' : 'Stáhnout JPG ↓';
    download.hidden = false;
    announce('');
  } catch {
    if (selection === mySelection) announce('Soubor se nepodařilo otevřít. Zkontrolujte celý sdílený odkaz a zkuste stránku načíst znovu.');
  }
}

async function start() {
  const value = new URLSearchParams(location.hash.slice(1)).get('k') || '';
  if (!/^[a-zA-Z0-9_-]{43}$/.test(value)) {
    announce('K otevření fotografie je potřeba celý sdílený odkaz.');
    return;
  }
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
  el('original').onclick = () => { if (active !== 'before') show('before'); };
  el('marked').onclick = () => { if (active !== 'current') show('current'); };
  await show(new URLSearchParams(location.search).get('original') === '1' ? 'before' : 'current');
}
start().catch(() => announce('Fotografii se nepodařilo otevřít. Zkuste znovu načíst celý odkaz.'));
