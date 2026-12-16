(() => {
  const $ = (s) => document.querySelector(s);
  const nav = $('#nav'), menu = $('.menu-btn');
  if (menu) {
    const set = (open) => { nav.classList.toggle('open', open); menu.setAttribute('aria-expanded', open); menu.textContent = open ? 'Close' : 'Menu'; };
    menu.addEventListener('click', () => set(!nav.classList.contains('open')));
    nav.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') set(false); });
  }

  const box = $('#lightbox');
  if (box) document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-full]');
    if (!b) return;
    const img = box.querySelector('img');
    img.src = b.dataset.full; img.alt = b.dataset.caption;
    box.querySelector('p').textContent = b.dataset.caption;
    box.showModal();
  });

  const bar = $('.mobile-book'), section = $('#book');
  if (bar && 'IntersectionObserver' in window) {
    // Hide the floating button while the hero's own button, or the booking form, is on screen.
    const seen = new Map(), io = new IntersectionObserver((entries) => {
      entries.forEach((e) => seen.set(e.target, e.isIntersecting));
      bar.classList.toggle('away', [...seen.values()].some(Boolean));
    });
    [section, $('.hero-actions')].forEach((el) => el && io.observe(el));
  }

  const form = $('#booking-form');
  if (!form) return;
  const steps = [...form.querySelectorAll('.step')], next = $('#next'), back = $('#back');
  const err = $('#form-error'), summary = $('#summary'), slots = $('#slots'), status = $('#slots-status'), dates = $('#dates');
  const state = { step: 1, service: null, date: null, dateLabel: '', time: null };
  let request = 0, busy = false;

  const closed = form.dataset.closed.split(',').filter(Boolean).map(Number);
  const start = Date.parse(form.dataset.today + 'T00:00:00Z');
  const fmt = (d, o) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' }).format(d);
  for (let i = 0; i <= +form.dataset.days; i++) {
    const d = new Date(start + i * 864e5), b = document.createElement('button');
    b.type = 'button'; b.className = 'date'; b.dataset.date = d.toISOString().slice(0, 10);
    b.dataset.label = fmt(d, { weekday: 'long', day: 'numeric', month: 'long' });
    b.disabled = closed.includes(d.getUTCDay());
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', b.dataset.label + (b.disabled ? ', closed' : ''));
    const top = document.createElement('span'); top.textContent = fmt(d, { weekday: 'short' });
    const num = document.createElement('b'); num.textContent = d.getUTCDate();
    const bot = document.createElement('span'); bot.textContent = b.disabled ? 'Closed' : fmt(d, { month: 'short' });
    b.append(top, num, bot); dates.append(b);
  }

  function ready() {
    if (state.step === 1) return !!state.service;
    if (state.step === 2) return !!state.date;
    if (state.step === 3) return !!state.time;
    return !busy;
  }
  function render() {
    steps.forEach((s) => (s.hidden = +s.dataset.step !== state.step));
    back.hidden = state.step === 1;
    next.textContent = state.step === 4 ? (busy ? 'Sending…' : 'Request appointment') : 'Continue';
    next.disabled = !ready();
    summary.hidden = !state.service || state.step === 1;
    if (state.service) fillSummary(summary);
  }
  function fillSummary(el) {
    const s = state.service.dataset, t = document.createElement('strong');
    t.textContent = s.name;
    let line = `${s.price}, ${s.duration}`;
    el.replaceChildren(t, document.createTextNode(line));
    if (state.date && state.step > 2) el.append(document.createElement('br'), document.createTextNode(state.dateLabel + (state.time && state.step > 3 ? ' at ' + state.time : '')));
  }
  async function loadSlots() {
    const mine = ++request;
    state.time = null; slots.replaceChildren(); status.textContent = 'Checking available times…'; render();
    try {
      const r = await fetch(`/api/slots?service=${state.service.value}&date=${state.date}`);
      const data = await r.json();
      if (mine !== request) return;
      if (!r.ok) throw new Error(data.error);
      status.textContent = data.slots.length ? '' : 'No times are open on this day. Go back and try another date.';
      for (const t of data.slots) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'slot'; b.textContent = t.time; b.setAttribute('aria-pressed', 'false');
        slots.append(b);
      }
    } catch (e) {
      if (mine !== request) return;
      status.textContent = e.message && !(e instanceof TypeError) ? e.message : 'Times could not be loaded. Check your connection, then go back and try again.';
    }
  }
  function go(step) {
    state.step = step; err.textContent = ''; render();
    if (step === 3) loadSlots();
  }

  form.addEventListener('change', (e) => {
    if (e.target.name === 'service') { state.service = e.target; state.time = null; render(); }
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); if (state.step === 4) send(); });
  dates.addEventListener('click', (e) => {
    const b = e.target.closest('.date');
    if (!b || b.disabled) return;
    dates.querySelectorAll('.date').forEach((x) => x.setAttribute('aria-pressed', x === b));
    state.date = b.dataset.date; state.dateLabel = b.dataset.label; state.time = null; render();
  });
  slots.addEventListener('click', (e) => {
    const b = e.target.closest('.slot');
    if (!b) return;
    slots.querySelectorAll('.slot').forEach((x) => x.setAttribute('aria-pressed', x === b));
    state.time = b.textContent; render();
  });
  back.addEventListener('click', () => go(state.step - 1));
  next.addEventListener('click', () => (state.step === 4 ? send() : go(state.step + 1)));

  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-book]');
    if (!a || form.hidden) return;
    const r = form.querySelector(`input[name=service][value="${a.dataset.book}"]`);
    if (r) { r.checked = true; state.service = r; state.time = null; go(2); }
  });

  async function send() {
    if (busy) return;
    const f = form.elements;
    busy = true; err.textContent = ''; render();
    let conflict = false;
    try {
      const r = await fetch('/api/bookings', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ service: state.service.value, date: state.date, time: state.time, name: f.name.value, phone: f.phone.value, email: f.email.value, notes: f.notes.value, consent: f.consent.checked, website: f.website.value }),
      });
      const data = await r.json();
      if (!r.ok) { conflict = r.status === 409; throw new Error(data.error); }
      form.hidden = true;
      const done = $('#booking-done');
      fillSummary($('#done-summary'));
      $('#done-link').href = data.url;
      done.hidden = false; done.focus();
    } catch (e) {
      const msg = e.message && !(e instanceof TypeError) ? e.message : 'Your request could not be sent. Check your connection and try again.';
      busy = false;
      if (conflict) go(3); else render();
      err.textContent = msg;
      return;
    }
    busy = false;
  }
  render();
})();
