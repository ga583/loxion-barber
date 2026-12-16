import { getSettings, esc, fmtTime, fmtPrice, fmtDate } from './util.js';
import { localNow } from './booking.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const isPlaceholder = (v) => !v || v.includes('[');
const lines = (v) => esc(v).replace(/\n/g, '<br>');
const paras = (v) => v.split(/\n\s*\n/).map((p) => `<p>${lines(p)}</p>`).join('');
const duration = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const digits = (v) => v.replace(/\D/g, '');

function waNumber(v, cc) {
  let d = digits(v);
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = cc + d.slice(1);
  return d;
}

function page({ title, description = '', robots = '', body, scripts = '', head = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${robots ? `<meta name="robots" content="${robots}">` : ''}
<meta name="theme-color" content="#000000">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bodoni+Moda:opsz,wght@6..96,400;6..96,500&family=Jost:wght@300;400;500&display=swap">
<link rel="stylesheet" href="/styles.css">
${head}
</head>
<body>
${body}
${scripts}
</body>
</html>`;
}

function contactItem(label, value, href, external) {
  const v = isPlaceholder(value) || !href ? `<span>${lines(value)}</span>`
    : `<a href="${esc(href)}"${external ? ' target="_blank" rel="noopener"' : ''}>${lines(value)}</a>`;
  return `<div class="contact-item"><dt>${label}</dt><dd>${v}</dd></div>`;
}

function socials(s) {
  return [['Instagram', s.instagram], ['Facebook', s.facebook], ['TikTok', s.tiktok]]
    .map(([n, u]) => u ? `<li><a href="${esc(u)}" target="_blank" rel="noopener">${n}</a></li>` : `<li class="placeholder">[${n} link]</li>`).join('');
}

export async function renderHome(db, url) {
  const s = await getSettings(db);
  const [sv, hr, te, ga] = await db.batch([
    db.prepare('SELECT * FROM services WHERE visible = 1 ORDER BY sort, id'),
    db.prepare('SELECT * FROM hours ORDER BY weekday'),
    db.prepare('SELECT * FROM testimonials WHERE visible = 1 ORDER BY sort, id'),
    db.prepare('SELECT * FROM gallery WHERE visible = 1 ORDER BY sort, id'),
  ]);
  const services = sv.results, hours = hr.results, reviews = te.results, photos = ga.results;
  const now = localNow(s.timezone);
  const today = new Date(now.date + 'T00:00:00Z').getUTCDay();
  const canBook = s.booking_enabled === '1' && services.length > 0;
  const closedDays = hours.filter((h) => h.closed).map((h) => h.weekday);

  const nav = [['#about', 'About'], ['#services', 'Services'], photos.length && ['#gallery', 'Gallery'], reviews.length && ['#reviews', 'Reviews'], ['#visit', 'Hours and location']].filter(Boolean)
    .map(([h, t]) => `<li><a href="${h}">${t}</a></li>`).join('');

  const booking = !canBook ? `<p class="closed-note">Online booking is closed at the moment. Please contact the shop to arrange an appointment.</p>` : `
<form id="booking-form" novalidate data-today="${now.date}" data-days="${esc(s.max_days_ahead)}" data-closed="${closedDays.join(',')}">
  <fieldset class="step" data-step="1">
    <legend>Choose a service</legend>
    <div class="choices">
      ${services.map((x) => `<label class="choice"><input type="radio" name="service" value="${x.id}" data-name="${esc(x.name)}" data-price="${esc(fmtPrice(x.price_cents, s.currency))}" data-duration="${duration(x.duration)}"><span class="choice-name">${esc(x.name)}</span><span class="choice-meta">${duration(x.duration)}</span><span class="choice-price">${esc(fmtPrice(x.price_cents, s.currency))}</span></label>`).join('')}
    </div>
  </fieldset>
  <fieldset class="step" data-step="2" hidden>
    <legend>Choose a date</legend>
    <div class="dates" id="dates"></div>
  </fieldset>
  <fieldset class="step" data-step="3" hidden>
    <legend>Choose a time</legend>
    <p class="hint" id="slots-status" role="status"></p>
    <div class="slots" id="slots"></div>
  </fieldset>
  <fieldset class="step" data-step="4" hidden>
    <legend>Your details</legend>
    <label class="field">Name<input name="name" autocomplete="name" maxlength="80" required></label>
    <label class="field">Phone or WhatsApp number<input name="phone" type="tel" autocomplete="tel" inputmode="tel" maxlength="30" required></label>
    <label class="field">Email (optional)<input name="email" type="email" autocomplete="email" maxlength="160"></label>
    <label class="field">Anything the barber should know? (optional)<textarea name="notes" rows="3" maxlength="500"></textarea></label>
    <div class="trap" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
    <label class="consent"><input type="checkbox" name="consent" required><span>${esc(s.business_name)} may use these details to manage my appointment. <a href="/privacy" target="_blank">Privacy notice</a></span></label>
  </fieldset>
  <div class="ticket" id="summary" hidden></div>
  <p class="form-error" id="form-error" role="alert"></p>
  <div class="form-actions">
    <button type="button" class="btn btn-ghost" id="back" hidden>Back</button>
    <button type="button" class="btn btn-solid" id="next" disabled>Continue</button>
  </div>
  <noscript><p>Online booking needs JavaScript. Please contact the shop to book.</p></noscript>
</form>
<div id="booking-done" class="done" hidden tabindex="-1">
  <h3>Request sent</h3>
  <p>Your appointment is <strong>awaiting approval</strong>. It is not confirmed until the shop accepts it.</p>
  <div class="ticket" id="done-summary"></div>
  <p>Keep this private link to check whether it has been approved:</p>
  <p><a id="done-link" class="btn btn-solid" href="#">Check booking status</a></p>
</div>`;

  const map = s.map_url ? `<a class="btn btn-ghost" href="${esc(s.map_url)}" target="_blank" rel="noopener">Get directions</a>`
    : !isPlaceholder(s.address) ? `<a class="btn btn-ghost" href="https://www.google.com/maps/search/?api=1&amp;query=${esc(encodeURIComponent(s.address.replace(/\n/g, ', ')))}" target="_blank" rel="noopener">Get directions</a>` : '';

  const body = `
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<a class="brand" href="/">
  <img src="/IMG-20261216-WA0000.jpg" alt="Loxion Barber" class="brand-logo">
</a>  <button class="menu-btn" aria-expanded="false" aria-controls="nav">Menu</button>
  <nav id="nav" aria-label="Main"><ul>${nav}</ul>${canBook ? '<a class="btn btn-light nav-book" href="#book">Book appointment</a>' : ''}</nav>
</header>
<main id="main">
  <section class="hero">
    <img src="${esc(s.hero_image)}" srcset="${esc(s.hero_image_small)} 800w, ${esc(s.hero_image)} 1920w" sizes="100vw" alt="" fetchpriority="high">
    <div class="hero-copy">
      <h1>${esc(s.business_name)}</h1>
      <p class="hero-tag">${esc(s.tagline)}</p>
      <p class="hero-text">${esc(s.hero_text)}</p>
      <div class="hero-actions">
        ${canBook ? '<a class="btn btn-light" href="#book">Book an appointment</a>' : ''}
        <a class="btn btn-outline" href="#services">View prices</a>
      </div>
    </div>
  </section>

  <section class="section about" id="about">
    <div class="wrap about-grid">
      <div class="about-copy"><h2>${esc(s.about_title)}</h2>${paras(s.about_text)}</div>
      <figure class="frame"><img src="${esc(s.about_image)}" srcset="${esc(s.about_image_small)} 700w, ${esc(s.about_image)} 1400w" sizes="(min-width: 900px) 42vw, 92vw" alt="Inside ${esc(s.business_name)}" loading="lazy"></figure>
    </div>
  </section>

  <section class="section board-section" id="services">
    <div class="wrap">
      <div class="board">
        <h2>Services and prices</h2>
        ${services.length ? `<ul class="tariff">${services.map((x) => `<li>
          <div class="tariff-line"><h3>${esc(x.name)}</h3><span class="leader" aria-hidden="true"></span><span class="price">${esc(fmtPrice(x.price_cents, s.currency))}</span></div>
          <p>${x.description ? esc(x.description) + ' ' : ''}<span class="mins">${duration(x.duration)}</span></p>
          ${canBook ? `<a class="tariff-book" href="#book" data-book="${x.id}" aria-label="Book ${esc(x.name)}">Book this</a>` : ''}
        </li>`).join('')}</ul>` : '<p>Our service list is being updated. Please contact the shop for prices.</p>'}
      </div>
    </div>
  </section>

  ${photos.length ? `<section class="section" id="gallery">
    <div class="wrap">
      <h2>The work</h2>
      <ul class="gallery gallery-${esc(s.gallery_layout)}">${photos.map((g) => `<li><button type="button" data-full="${esc(g.src)}" data-caption="${esc(g.caption)}" aria-label="Enlarge photo${g.caption ? ': ' + esc(g.caption) : ''}"><img src="${esc(g.src_small)}" alt="${esc(g.caption || 'Haircut at ' + s.business_name)}" loading="lazy"></button>${g.caption ? `<span>${esc(g.caption)}</span>` : ''}</li>`).join('')}</ul>
    </div>
    <dialog class="lightbox" id="lightbox" aria-label="Photo"><form method="dialog"><button class="btn btn-light">Close</button></form><img alt=""><p></p></dialog>
  </section>` : ''}

  <section class="section booking" id="book">
    <div class="wrap booking-grid">
      <div class="booking-intro">
        <h2>Book an appointment</h2>
        <p>Pick a service, a day and a time. The shop reviews every request, and your appointment is confirmed once it has been approved.</p>
      </div>
      <div class="booking-panel">${booking}</div>
    </div>
  </section>

  ${reviews.length ? `<section class="section reviews" id="reviews">
    <div class="wrap">
      <h2>From the chair</h2>
      <ul class="quotes">${reviews.map((r) => `<li><blockquote><p>${lines(r.quote)}</p></blockquote><cite>${esc(r.author)}</cite></li>`).join('')}</ul>
    </div>
  </section>` : ''}

  <section class="section visit" id="visit">
    <div class="wrap visit-grid">
      <div>
        <h2>Opening hours</h2>
        <table class="hours"><tbody>${[1, 2, 3, 4, 5, 6, 0].map((d) => {
          const h = hours.find((x) => x.weekday === d);
          const t = !h || h.closed ? 'Closed' : `${fmtTime(h.open_min)} to ${fmtTime(h.close_min)}${h.break_start != null ? `<small>Break ${fmtTime(h.break_start)} to ${fmtTime(h.break_end)}</small>` : ''}`;
          return `<tr${d === today ? ' class="today"' : ''}><th scope="row">${DAYS[d]}${d === today ? ' <small>Today</small>' : ''}</th><td>${t}</td></tr>`;
        }).join('')}</tbody></table>
      </div>
      <div>
        <h2>Find us</h2>
        <dl class="contact">
          ${contactItem('Address', s.address, null)}
          ${contactItem('Phone', s.phone, 'tel:' + s.phone.replace(/[^\d+]/g, ''))}
          ${contactItem('WhatsApp', s.whatsapp, 'https://wa.me/' + waNumber(s.whatsapp, s.country_code), true)}
          ${contactItem('Email', s.email, 'mailto:' + s.email)}
        </dl>
        ${map}
        <h3 class="follow">Follow the shop</h3>
        <ul class="socials">${socials(s)}</ul>
      </div>
    </div>
  </section>
</main>
<footer class="footer">
  <div class="wrap footer-grid">
    <p class="footer-brand">${esc(s.business_name)}</p>
    <ul class="footer-nav">${nav}</ul>
    <ul class="socials">${socials(s)}</ul>
    <p class="fine">&copy; ${now.date.slice(0, 4)} ${esc(s.business_name)}. <a href="/privacy">Privacy</a></p>
  </div>
</footer>
${canBook ? '<a class="mobile-book btn btn-light" href="#book">Book an appointment</a>' : ''}`;

  return page({
    title: s.seo_title, description: s.seo_description,
    robots: s.allow_indexing === '1' ? '' : 'noindex',
    head: `<meta property="og:type" content="website"><meta property="og:title" content="${esc(s.seo_title)}"><meta property="og:description" content="${esc(s.seo_description)}"><link rel="canonical" href="${esc(url.origin)}/">`,
    body, scripts: '<script src="/site.js" defer></script>',
  });
}

const STATUS = {
  pending: ['Awaiting approval', 'The shop has your request and has not answered it yet. This time is being held for you. Check back on this page for the answer.'],
  confirmed: ['Confirmed', 'Your appointment is booked. See you in the chair.'],
  rejected: ['Not approved', 'The shop could not take this appointment. You are welcome to request another time.'],
  cancelled: ['Cancelled', 'This appointment has been cancelled. You are welcome to request another time.'],
};

export async function renderStatus(db, token) {
  const b = await db.prepare('SELECT service_name, price_cents, duration, date, start_min, status FROM bookings WHERE token = ?').bind(token).first();
  if (!b) return null;
  const s = await getSettings(db);
  const [label, msg] = STATUS[b.status];
  return page({
    title: `Booking status | ${s.business_name}`, robots: 'noindex',
    body: `<main class="plain"><div class="plain-box">
      <a class="brand" href="/">${esc(s.business_name)}</a>
      <p class="status status-${b.status}">${label}</p>
      <h1>${esc(b.service_name)}</h1>
      <dl class="facts">
        <dt>Date</dt><dd>${fmtDate(b.date)}</dd>
        <dt>Time</dt><dd>${fmtTime(b.start_min)}</dd>
        <dt>Duration</dt><dd>${duration(b.duration)}</dd>
        <dt>Price</dt><dd>${esc(fmtPrice(b.price_cents, s.currency))}</dd>
      </dl>
      <p>${msg}</p>
      <p>To change or cancel, contact the shop: ${esc(s.phone)}</p>
      <a class="btn btn-light" href="/">Back to the website</a>
    </div></main>`,
  });
}

export function renderPrivacy(s) {
  return page({
    title: `Privacy notice | ${s.business_name}`, robots: s.allow_indexing === '1' ? '' : 'noindex',
    body: `<main class="plain"><div class="plain-box prose">
      <a class="brand" href="/">${esc(s.business_name)}</a>
      <h1>Privacy notice</h1>
      <p>When you request an appointment we collect your name, your phone number and, if you choose to give them, your email address and a note for the barber.</p>
      <p>We use these details only to review your request, tell you whether it is approved and manage your appointment. We do not sell them or use them for advertising. They are visible only to the shop owner and are stored with our hosting provider, Cloudflare, which may process them outside South Africa.</p>
      <p>You can ask us what we hold about you, or ask us to correct or delete it, under the Protection of Personal Information Act (POPIA).</p>
      <p>Contact: ${esc(s.email)}, ${esc(s.phone)}</p>
      <a class="btn btn-light" href="/">Back to the website</a>
    </div></main>`,
  });
}

export function renderNotFound() {
  return page({
    title: 'Page not found', robots: 'noindex',
    body: `<main class="plain"><div class="plain-box"><h1>Page not found</h1><p>This page does not exist, or the booking link is incomplete.</p><a class="btn btn-light" href="/">Back to the website</a></div></main>`,
  });
}
