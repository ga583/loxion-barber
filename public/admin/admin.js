(() => {
  const $ = (s) => document.querySelector(s);
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let data = null, tab = 'bookings', filter = 'pending', setupMode = false, setupNeeded = false;

  // Tiny DOM helper. All text goes in as text nodes, so customer input can never run as HTML.
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else if (v != null) el.setAttribute(k, v);
    }
    el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
    return el;
  }
  const time = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const mins = (v) => (v ? +v.slice(0, 2) * 60 + +v.slice(3, 5) : null);
  const endMins = (v) => (v === '00:00' ? 1440 : mins(v));
  const timeVal = (m) => (m == null ? '' : m === 1440 ? '00:00' : time(m));
  const day = (d) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
  const money = (c) => data.settings.currency + (c % 100 ? (c / 100).toFixed(2) : c / 100);

  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.textContent = ''), 5000);
  }
  async function api(path, method = 'GET', body) {
    const opts = { method, headers: {} };
    if (body instanceof FormData || body instanceof Blob) opts.body = body;
    else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
    let r;
    try { r = await fetch('/api/admin' + path, opts); } catch { throw new Error('No connection. Check your internet and try again.'); }
    const out = await r.json().catch(() => ({ error: 'Unexpected response from the server.' }));
    if (!r.ok) {
      if (r.status === 401 && path !== '/login') { showAuth(); }
      throw new Error(out.error);
    }
    return out;
  }
  async function act(fn, done) {
    try { await fn(); await load(); if (done) toast(done); } catch (e) { toast(e.message); }
  }
  async function deriveKey(email, password) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: enc.encode('loxion-barber:' + email.trim().toLowerCase()) }, base, 256);
    return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------- login and setup
  const form = $('#auth-form');
  function showAuth() {
    $('#app').hidden = true; $('#auth').hidden = false;
    const s = setupMode || setupNeeded;
    $('#auth-title').textContent = setupNeeded ? 'Create your owner login' : s ? 'Reset your login' : 'Log in';
    $('#auth-intro').textContent = s ? 'Enter the setup code you chose when the website was deployed, then pick your email and a password of at least 10 characters.' : '';
    $('#token-field').hidden = $('#confirm-field').hidden = !s;
    $('#auth-submit').textContent = s ? 'Save and log in' : 'Log in';
    $('#auth-toggle').hidden = setupNeeded;
    $('#auth-toggle').textContent = s ? 'Back to log in' : 'Forgot your password?';
    $('#auth-error').textContent = '';
  }
  $('#auth-toggle').addEventListener('click', () => { setupMode = !setupMode; showAuth(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements, s = setupMode || setupNeeded, err = $('#auth-error'), btn = $('#auth-submit');
    err.textContent = '';
    if (s && f.password.value.length < 10) return void (err.textContent = 'Use a password of at least 10 characters.');
    if (s && f.password.value !== f.confirm.value) return void (err.textContent = 'The two passwords do not match.');
    btn.disabled = true;
    try {
      const key = await deriveKey(f.email.value, f.password.value);
      await api(s ? '/setup' : '/login', 'POST', { email: f.email.value, key, token: f.token.value });
      form.reset(); setupMode = setupNeeded = false;
      await load();
    } catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  });
  $('#logout').addEventListener('click', async () => {
    try { await api('/logout', 'POST', {}); } catch {}
    data = null; $('#view').replaceChildren(); showAuth();
  });

  // ---------- images: resized in the browser before upload
  function pick() {
    return new Promise((res) => {
      const p = $('#picker'); p.value = '';
      p.onchange = () => res(p.files[0]);
      p.click();
    });
  }
  async function resize(bitmap, max, quality) {
    const k = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const c = h('canvas'); c.width = Math.round(bitmap.width * k); c.height = Math.round(bitmap.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bitmap, 0, 0, c.width, c.height);
    const enc = (t) => new Promise((r) => c.toBlob(r, t, quality));
    let b = await enc('image/webp');
    if (!b || b.type !== 'image/webp') b = await enc('image/jpeg'); // Safari
    return b;
  }
  async function upload(path, done) {
    const file = await pick();
    if (!file) return;
    toast('Uploading photo…');
    await act(async () => {
      let bm;
      try { bm = await createImageBitmap(file); } catch { throw new Error('That photo could not be opened. Try a JPEG or PNG.'); }
      const fd = new FormData();
      fd.append('full', await resize(bm, path.includes('hero') ? 1920 : 1400, .8), 'full');
      fd.append('small', await resize(bm, path.includes('hero') ? 900 : 700, .75), 'small');
      await api(path, 'POST', fd);
    }, done);
  }

  // ---------- views
  const views = {
    bookings() {
      const today = data.now.date;
      const groups = {
        pending: ['Waiting for you', (b) => b.status === 'pending' && b.date >= today],
        confirmed: ['Confirmed', (b) => b.status === 'confirmed' && b.date >= today],
        rejected: ['Rejected', (b) => b.status === 'rejected'],
        cancelled: ['Cancelled', (b) => b.status === 'cancelled'],
        past: ['Past', (b) => b.date < today && (b.status === 'pending' || b.status === 'confirmed')],
      };
      let list = data.bookings.filter(groups[filter][1]);
      if (filter === 'pending' || filter === 'confirmed') list.reverse();
      return [
        h('h2', {}, 'Bookings'),
        h('div', { class: 'filters' }, Object.entries(groups).map(([k, [label, fn]]) =>
          h('button', { 'aria-pressed': String(k === filter), onclick: () => { filter = k; render(); } }, `${label} (${data.bookings.filter(fn).length})`))),
        list.length ? list.map(bookingCard) : h('p', { class: 'empty' }, filter === 'pending' ? 'No requests are waiting. New ones will appear here.' : 'Nothing here.'),
      ];
    },
    availability() {
      const rows = [1, 2, 3, 4, 5, 6, 0].map((d) => {
        const x = data.hours.find((r) => r.weekday === d);
        const closed = h('input', { type: 'checkbox', checked: !x.closed, 'data-f': 'open' });
        const fields = [['open_min', 'Opens', x.open_min], ['close_min', 'Closes', x.close_min], ['break_start', 'Break from (optional)', x.break_start], ['break_end', 'Break until (optional)', x.break_end]]
          .map(([k, label, v]) => h('label', {}, label, h('input', { type: 'time', 'data-f': k, value: timeVal(v) })));
        const body = h('div', { class: 'two', hidden: !!x.closed }, fields);
        closed.addEventListener('change', () => (body.hidden = !closed.checked));
        return h('div', { class: 'card', 'data-day': String(d) },
          h('label', { class: 'check' }, closed, h('strong', {}, DAYS[d]), h('span', { class: 'muted' }, 'open')), body);
      });
      const saveHours = () => act(() => api('/hours', 'PUT', {
        hours: rows.map((c) => {
          const v = (k) => c.querySelector(`[data-f=${k}]`).value;
          const old = data.hours.find((r) => r.weekday === +c.dataset.day);
          return { weekday: +c.dataset.day, closed: !c.querySelector('[data-f=open]').checked, open_min: mins(v('open_min')) ?? old.open_min, close_min: endMins(v('close_min')) ?? old.close_min, break_start: mins(v('break_start')), break_end: endMins(v('break_end')) };
        }),
      }), 'Opening hours saved.');

      const s = data.settings;
      const rules = h('form', { class: 'card' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'booking_enabled', checked: s.booking_enabled === '1' }), 'Accept booking requests on the website'),
        field('Barbers who can take a customer at the same time', 'chairs', { type: 'number', min: '1', max: '20' }),
        h('label', {}, 'Offer a start time every', h('select', { name: 'slot_interval' }, ['5', '10', '15', '20', '30', '60'].map((v) => h('option', { value: v, selected: v === s.slot_interval }, v + ' minutes')))),
        field('Least notice a customer must give (hours)', 'min_notice_hours', { type: 'number', min: '0', max: '168' }),
        field('How far ahead customers can book (days)', 'max_days_ahead', { type: 'number', min: '1', max: '365' }),
        h('div', {}, h('button', { class: 'primary' }, 'Save booking rules')));
      rules.addEventListener('submit', (e) => {
        e.preventDefault();
        const f = rules.elements;
        act(() => api('/settings', 'PUT', { booking_enabled: f.booking_enabled.checked ? '1' : '0', chairs: f.chairs.value, slot_interval: f.slot_interval.value, min_notice_hours: f.min_notice_hours.value, max_days_ahead: f.max_days_ahead.value }), 'Booking rules saved.');
      });

      const block = h('form', { class: 'card' },
        h('label', {}, 'Date', h('input', { type: 'date', name: 'date', required: true, min: data.now.date })),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'all', checked: true }), 'The whole day'),
        h('div', { class: 'two', hidden: true }, h('label', {}, 'From', h('input', { type: 'time', name: 'from', value: '12:00' })), h('label', {}, 'Until', h('input', { type: 'time', name: 'to', value: '14:00' }))),
        h('label', {}, 'Note for yourself (optional)', h('input', { name: 'note', maxlength: '120', placeholder: 'Public holiday, family day…' })),
        h('div', {}, h('button', { class: 'primary' }, 'Block this time')));
      block.elements.all.addEventListener('change', (e) => (block.querySelector('.two').hidden = e.target.checked));
      block.addEventListener('submit', (e) => {
        e.preventDefault();
        const f = block.elements, b = { date: f.date.value, note: f.note.value, start_min: f.all.checked ? 0 : mins(f.from.value), end_min: f.all.checked ? 1440 : endMins(f.to.value) };
        const clash = data.bookings.filter((k) => k.date === b.date && ['pending', 'confirmed'].includes(k.status) && k.start_min < b.end_min && k.start_min + k.duration > b.start_min).length;
        if (clash && !confirm(`There ${clash === 1 ? 'is 1 booking' : `are ${clash} bookings`} during this time. Blocking it stops new requests but does not cancel existing ones. Block anyway?`)) return;
        act(() => api('/blocks', 'POST', b), 'Time blocked.');
      });

      return [
        h('h2', {}, 'Opening hours'), h('p', { class: 'lead' }, 'These show on the website and decide which times customers can request.'),
        rows, h('button', { class: 'primary', onclick: saveHours }, 'Save opening hours'),
        h('h3', {}, 'Block out time'), h('p', { class: 'lead' }, 'Holidays, days off or a few hours away from the shop.'), block,
        data.blocks.map((b) => h('div', { class: 'card' }, h('div', { class: 'row between' },
          h('span', {}, h('strong', {}, day(b.date)), ' ', b.start_min === 0 && b.end_min === 1440 ? 'all day' : `${time(b.start_min)} to ${time(b.end_min)}`, b.note ? ` (${b.note})` : ''),
          h('button', { class: 'danger', onclick: () => act(() => api('/blocks/' + b.id, 'DELETE'), 'Time opened up again.') }, 'Unblock')))),
        h('h3', {}, 'Booking rules'), rules,
      ];
    },
    services() {
      const card = (x) => {
        const f = h('form', { class: 'card', 'data-service': String(x.id ?? 'new') },
          h('label', {}, 'Service name', h('input', { name: 'name', value: x.name || '', maxlength: '80', required: true })),
          h('label', {}, 'Description', h('textarea', { name: 'description', rows: '2', maxlength: '400' }, x.description || '')),
          h('div', { class: 'two' },
            h('label', {}, `Price (${data.settings.currency})`, h('input', { name: 'price', type: 'number', min: '0', step: '0.01', required: true, value: x.id ? String(x.price_cents / 100) : '' })),
            h('label', {}, 'Duration (minutes)', h('input', { name: 'duration', type: 'number', min: '5', max: '480', step: '5', required: true, value: String(x.duration || 30) }))),
          h('label', {}, 'Position in the list (1 is first)', h('input', { name: 'sort', type: 'number', value: String(x.sort ?? data.services.length + 1) })),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'visible', checked: x.id ? !!x.visible : true }), 'Show on the website'),
          h('div', { class: 'row between' },
            h('button', { class: 'primary' }, x.id ? 'Save service' : 'Add service'),
            x.id && h('button', { type: 'button', class: 'danger', onclick: () => confirm(`Delete “${x.name}”? Existing bookings for it are kept.`) && act(() => api('/services/' + x.id, 'DELETE'), 'Service deleted.') }, 'Delete')));
        f.addEventListener('submit', (e) => {
          e.preventDefault();
          const v = f.elements;
          act(() => api('/services' + (x.id ? '/' + x.id : ''), x.id ? 'PUT' : 'POST', { name: v.name.value, description: v.description.value, price_cents: Math.round(v.price.value * 100), duration: +v.duration.value, sort: +v.sort.value, visible: v.visible.checked }), x.id ? 'Service saved.' : 'Service added.');
        });
        return f;
      };
      return [h('h2', {}, 'Services'), h('p', { class: 'lead' }, 'The starting prices are samples. Change them to yours. To take a service off the website for a while, untick “Show on the website”.'),
        data.services.map(card), h('h3', {}, 'Add a service'), card({})];
    },
    gallery() {
      const s = data.settings, g = data.gallery;
      const main = (slot, label) => h('div', { class: 'card' }, h('strong', {}, label), h('img', { src: s[slot + '_image_small'], alt: '' }),
        h('div', {}, h('button', { onclick: () => upload('/image/' + slot, 'Photo replaced.') }, 'Replace photo')));
      const move = (i, by) => { const ids = g.map((p) => p.id); [ids[i], ids[i + by]] = [ids[i + by], ids[i]]; act(() => api('/gallery/order', 'PUT', { ids })); };
      const layout = h('select', {}, [['grid', 'Even grid'], ['feature', 'First photo large'], ['strip', 'Sideways scrolling strip']].map(([v, t]) => h('option', { value: v, selected: v === s.gallery_layout }, t)));
      layout.addEventListener('change', () => act(() => api('/settings', 'PUT', { gallery_layout: layout.value }), 'Gallery layout saved.'));
      return [
        h('h2', {}, 'Photos'), h('p', { class: 'lead' }, 'The starting photos are temporary stock images. Replace them with photos of your shop and your work. Photos are resized for you and shown in black and white.'),
        h('div', { class: 'photos' }, main('hero', 'Top of the homepage'), main('about', 'About section')),
        h('h3', {}, 'Haircut gallery'),
        h('label', { class: 'card' }, 'How the gallery is laid out', layout),
        h('p', {}, h('button', { class: 'primary', onclick: () => upload('/gallery', 'Photo added.') }, 'Upload a photo')),
        g.length ? h('div', { class: 'photos' }, g.map((p, i) => {
          const cap = h('input', { value: p.caption, maxlength: '120', placeholder: 'Caption (optional)', 'aria-label': 'Caption' });
          const vis = h('input', { type: 'checkbox', checked: !!p.visible });
          return h('div', { class: 'card', 'data-photo': String(p.id) }, h('img', { src: p.src_small, alt: '' }), cap,
            h('label', { class: 'check' }, vis, 'Show on the website'),
            h('div', { class: 'row' },
              h('button', { class: 'primary', onclick: () => act(() => api('/gallery/' + p.id, 'PUT', { caption: cap.value, visible: vis.checked }), 'Photo saved.') }, 'Save'),
              h('button', { onclick: () => upload(`/gallery/${p.id}/photo`, 'Photo replaced.') }, 'Replace'),
              h('button', { class: 'danger', onclick: () => confirm('Delete this photo?') && act(() => api('/gallery/' + p.id, 'DELETE'), 'Photo deleted.') }, 'Delete'),
              i > 0 && h('button', { onclick: () => move(i, -1), 'aria-label': 'Move earlier' }, '↑'),
              i < g.length - 1 && h('button', { onclick: () => move(i, 1), 'aria-label': 'Move later' }, '↓')));
        })) : h('p', { class: 'empty' }, 'No photos yet. The gallery section is hidden on the website until you upload one.'),
      ];
    },
    reviews() {
      const card = (x) => {
        const f = h('form', { class: 'card', 'data-review': String(x.id ?? 'new') },
          h('label', {}, 'Customer name', h('input', { name: 'author', value: x.author || '', maxlength: '80', required: true })),
          h('label', {}, 'What they said', h('textarea', { name: 'quote', rows: '3', maxlength: '800', required: true }, x.quote || '')),
          h('label', {}, 'Position (1 is first)', h('input', { name: 'sort', type: 'number', value: String(x.sort ?? data.testimonials.length + 1) })),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'visible', checked: x.id ? !!x.visible : true }), 'Show on the website'),
          h('div', { class: 'row between' }, h('button', { class: 'primary' }, x.id ? 'Save review' : 'Add review'),
            x.id && h('button', { type: 'button', class: 'danger', onclick: () => confirm('Delete this review?') && act(() => api('/testimonials/' + x.id, 'DELETE'), 'Review deleted.') }, 'Delete')));
        f.addEventListener('submit', (e) => {
          e.preventDefault();
          const v = f.elements;
          act(() => api('/testimonials' + (x.id ? '/' + x.id : ''), x.id ? 'PUT' : 'POST', { author: v.author.value, quote: v.quote.value, sort: +v.sort.value, visible: v.visible.checked }), x.id ? 'Review saved.' : 'Review added.');
        });
        return f;
      };
      return [h('h2', {}, 'Reviews'), h('p', { class: 'lead' }, 'The three starting reviews are samples. Replace them with real ones, or delete them and the section disappears.'),
        data.testimonials.map(card), h('h3', {}, 'Add a review'), card({})];
    },
    business() {
      const groups = [
        ['About the shop', [['business_name', 'Business name'], ['tagline', 'Line under the name'], ['hero_text', 'Homepage introduction', 3], ['about_title', 'About heading'], ['about_text', 'About text (leave an empty line between paragraphs)', 7]]],
        ['Contact and location', [['phone', 'Phone number'], ['whatsapp', 'WhatsApp number'], ['email', 'Email address'], ['address', 'Address', 3], ['map_url', 'Google Maps link (optional, starts with https://)']]],
        ['Social media', [['instagram', 'Instagram link'], ['facebook', 'Facebook link'], ['tiktok', 'TikTok link']]],
        ['Regional', [['currency', 'Currency symbol'], ['country_code', 'Phone country code (27 is South Africa)'], ['timezone', 'Timezone']]],
        ['Google and search', [['seo_title', 'Page title in search results'], ['seo_description', 'Description in search results', 3]]],
      ];
      const f = h('form', {},
        groups.map(([title, fields]) => [h('h3', {}, title), h('div', { class: 'card' }, fields.map(([k, label, rows]) =>
          h('label', {}, label, rows ? h('textarea', { name: k, rows: String(rows) }, data.settings[k]) : h('input', { name: k, value: data.settings[k] }))))]),
        h('div', { class: 'card' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'allow_indexing', checked: data.settings.allow_indexing === '1' }), 'Let Google list this website'),
          h('span', { class: 'muted' }, 'Leave this off until your real details, prices and photos are in.')),
        h('button', { class: 'primary' }, 'Save business details'));
      f.addEventListener('submit', (e) => {
        e.preventDefault();
        const out = { allow_indexing: f.elements.allow_indexing.checked ? '1' : '0' };
        for (const [, fields] of groups) for (const [k] of fields) out[k] = f.elements[k].value;
        act(() => api('/settings', 'PUT', out), 'Business details saved.');
      });
      return [h('h2', {}, 'Business details'), h('p', { class: 'lead' }, 'Anything in [square brackets] is a placeholder waiting for your real information.'), f];
    },
    account() {
      const f = h('form', { class: 'card' },
        h('label', {}, 'Your login email', h('input', { name: 'email', type: 'email', autocomplete: 'username', required: true })),
        h('label', {}, 'Current password', h('input', { name: 'old', type: 'password', autocomplete: 'current-password', required: true })),
        h('label', {}, 'New password (at least 10 characters)', h('input', { name: 'next', type: 'password', autocomplete: 'new-password', required: true, minlength: '10' })),
        h('div', {}, h('button', { class: 'primary' }, 'Change password')));
      f.addEventListener('submit', (e) => {
        e.preventDefault();
        const v = f.elements;
        act(async () => {
          if (v.next.value.length < 10) throw new Error('Use a password of at least 10 characters.');
          await api('/password', 'POST', { oldKey: await deriveKey(v.email.value, v.old.value), newKey: await deriveKey(v.email.value, v.next.value) });
        }, 'Password changed. Other devices have been logged out.');
      });
      return [h('h2', {}, 'Password and backup'), f,
        h('h3', {}, 'Backup'),
        h('div', { class: 'card' }, h('span', {}, 'Download one file with your bookings, services, hours, reviews, text and uploaded photos. Do this once a week and keep it somewhere private, because it contains customers’ phone numbers.'),
          h('div', {}, h('button', { onclick: downloadBackup }, 'Download backup'))),
        h('div', { class: 'card' }, h('span', {}, 'Restore from a backup file. This replaces everything on the website with what is in the file.'),
          h('label', {}, 'Backup file', h('input', { type: 'file', accept: '.json,application/json', onchange: restoreBackup })))];
    },
  };

  function field(label, name, attrs) {
    return h('label', {}, label, h('input', { name, value: data.settings[name], ...attrs }));
  }

  function bookingCard(b) {
    const link = location.origin + '/booking/' + b.token;
    const when = `${day(b.date)} at ${time(b.start_min)}`;
    const shop = data.settings.business_name;
    const text = {
      pending: `Hi ${b.name}, this is ${shop} about your request for a ${b.service_name} on ${when}.`,
      confirmed: `Hi ${b.name}, your ${b.service_name} at ${shop} on ${when} is confirmed. See you then. ${link}`,
      rejected: `Hi ${b.name}, unfortunately ${shop} can't take your ${b.service_name} request for ${when}. You're welcome to request another time: ${location.origin}/#book`,
      cancelled: `Hi ${b.name}, your ${b.service_name} at ${shop} on ${when} has been cancelled. You can request another time: ${location.origin}/#book`,
    }[b.status];
    const go = (action, label, cls, ask) => h('button', { class: cls, onclick: () => (!ask || confirm(ask)) && act(() => api(`/bookings/${b.id}/${action}`, 'POST', {}), { approve: 'Appointment confirmed. Let the customer know with the WhatsApp button under “Confirmed”.', reject: 'Request rejected. The time is open again.', cancel: 'Appointment cancelled. The time is open again.' }[action]) }, label);
    return h('div', { class: 'card booking ' + b.status, 'data-name': b.name },
      h('div', { class: 'row between' }, h('h4', {}, when), h('span', { class: 'badge ' + b.status }, b.status)),
      h('div', {}, h('strong', {}, b.name), ` for ${b.service_name}`),
      h('details', {}, h('summary', {}, 'Appointment details'), h('dl', {},
        [['Phone', b.phone], ['Email', b.email || 'Not given'], ['Note', b.notes || 'None'], ['Duration', b.duration + ' min'], ['Price', money(b.price_cents)], ['Requested', new Date(b.created_at).toLocaleString('en-GB')]]
          .map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))),
      h('div', { class: 'row' },
        b.status === 'pending' && [go('approve', 'Approve', 'primary'), go('reject', 'Reject', 'danger', `Reject ${b.name}’s request for ${when}?`)],
        b.status === 'confirmed' && go('cancel', 'Cancel appointment', 'danger', `Cancel ${b.name}’s appointment on ${when}?`),
        h('a', { class: 'action', target: '_blank', rel: 'noopener', href: `https://wa.me/${b.phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}` }, b.status === 'pending' ? 'WhatsApp customer' : 'Send update on WhatsApp'),
        b.email && h('a', { class: 'action', href: `mailto:${b.email}?subject=${encodeURIComponent('Your appointment at ' + shop)}&body=${encodeURIComponent(text)}` }, 'Email'),
        (b.status === 'rejected' || b.status === 'cancelled') && h('button', { class: 'danger', onclick: () => confirm('Permanently delete this booking and the customer’s details?') && act(() => api('/bookings/' + b.id, 'DELETE'), 'Booking deleted.') }, 'Delete')));
  }

  // ---------- backup
  const mediaKeys = (t) => {
    const urls = [...t.gallery.flatMap((g) => [g.src, g.src_small]), ...t.settings.filter((r) => /_image/.test(r.key)).map((r) => r.value)];
    return [...new Set(urls.filter((u) => u.startsWith('/media/')).map((u) => u.slice(7)))];
  };
  async function downloadBackup() {
    toast('Preparing backup…');
    try {
      const b = await api('/backup');
      b.media = {};
      for (const k of mediaKeys(b.tables)) {
        const r = await fetch('/media/' + k);
        if (!r.ok) continue;
        const blob = await r.blob();
        b.media[k] = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
      }
      const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(b)], { type: 'application/json' })), download: `loxion-backup-${data.now.date}.json` });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('Backup downloaded.');
    } catch (e) { toast(e.message); }
  }
  async function restoreBackup(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !confirm('This replaces all current bookings, services, hours, reviews and text with the contents of this file. Continue?')) return;
    toast('Restoring…');
    act(async () => {
      let b;
      try { b = JSON.parse(await file.text()); } catch { throw new Error('That file is not a LOXION BARBER backup.'); }
      if (b.format !== 'loxion-backup-v1') throw new Error('That file is not a LOXION BARBER backup.');
      for (const [k, url] of Object.entries(b.media || {})) {
        const [head, body] = url.split(','), bin = atob(body), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await api('/media/' + k, 'PUT', new Blob([bytes]));
      }
      delete b.media;
      await api('/restore', 'POST', b);
    }, 'Backup restored.');
  }

  // ---------- shell
  function render() {
    document.querySelectorAll('#tabs button').forEach((b) => b.toggleAttribute('aria-current', false) || (b.dataset.tab === tab && b.setAttribute('aria-current', 'page')));
    const n = data.bookings.filter((b) => b.status === 'pending' && b.date >= data.now.date).length;
    $('#pending-count').hidden = !n; $('#pending-count').textContent = n;
    $('#view').replaceChildren(...[views[tab]()].flat(3).filter(Boolean));
  }
  async function load() {
    data = await api('/data');
    $('#auth').hidden = true; $('#app').hidden = false;
    render();
  }
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) { tab = b.dataset.tab; render(); window.scrollTo(0, 0); }
  });
  // Pick up new requests while the dashboard is open, without disturbing anything being typed.
  setInterval(async () => {
    if (!data || document.hidden || $('#app').hidden || tab !== 'bookings' || document.querySelector('#view details[open]')) return;
    try { await load(); } catch {}
  }, 60000);

  (async () => {
    try {
      const s = await api('/session');
      setupNeeded = s.setupNeeded;
      if (s.loggedIn) await load(); else showAuth();
    } catch (e) { showAuth(); $('#auth-error').textContent = e.message; }
  })();
})();
