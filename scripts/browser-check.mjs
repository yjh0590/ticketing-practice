import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { venues } from '../lib/venues.js';
import { categories } from '../lib/providers.js';
// Providers live inside category menus: open the right category, then the provider card.
async function openProvider(page, id) {
  const card = page.locator(`button[data-provider="${id}"]`);
  if (!(await card.isVisible())) {
    if (await page.locator('#menu-back').isVisible()) await page.click('#menu-back');
    await page.click(`[data-category="${categories.find(c => c.ids.includes(id)).id}"]`);
  }
  await card.click();
}

const port = 5198;
const server = spawn(process.execPath, ['scripts/serve.mjs'], { env: { ...process.env, PORT: String(port), SUPABASE_URL: '', SUPABASE_ANON_KEY: '' }, stdio: 'pipe', windowsHide: true });
let browser;
const stepKind = page => page.locator('.booking-main').getAttribute('data-step-kind');
const currentStep = page => page.evaluate(() => [...document.querySelectorAll('.booking-steps li')].findIndex(li => li.classList.contains('current')));
// Walks any provider flow to the result dialog, running per-step checks along the way.
const captchaDefaults = {};
async function completeFlow(page, id, checks = {}) {
  await openProvider(page, id);
  captchaDefaults[id] = await page.isChecked('#use-captcha'); await page.uncheck('#use-captcha');
  if (checks.venue) await page.selectOption('#venue', checks.venue);
  await page.click('#book-button'); await page.waitForSelector('#next-step');
  await checks.start?.(page);
  for (let guard = 0; guard < 10; guard++) {
    const kind = await stepKind(page), index = await currentStep(page);
    if (kind === 'seats') {
      if (checks.pick) await checks.pick(page);
      else { await page.click('.zone[data-zone="D"] text'); await page.click('[data-seat="D-8-11"]'); }
    }
    if (kind === 'option') { assert.equal(await page.locator('#next-step').isDisabled(), true, `${id} option required`); await page.locator('input[name="option"]').first().check(); }
    if (kind === 'fanclub') {
      assert.equal(await page.locator('#next-step').isDisabled(), true, `${id} fan-club verification required`);
      await page.fill('#member-code', 'WRONG123'); await page.press('#member-code', 'Enter');
      await page.waitForFunction(() => document.getElementById('member-error')?.textContent.includes('일치하지'));
      await page.fill('#member-code', (await page.locator('.member-card strong').textContent()).toLowerCase()); await page.press('#member-code', 'Enter');
      await page.waitForSelector('.verified');
    }
    const box = { membership: '#access-confirm', handoff: '#access-confirm', review: '#review-confirm', payment: '#payment-agreement' }[kind];
    if (box) { assert.equal(await page.locator('#next-step').isDisabled(), true, `${id} ${kind} requires confirmation`); await page.check(box); }
    await checks[kind]?.(page);
    await page.click('#next-step');
    if (kind === 'payment') { await page.waitForSelector('#result-dialog[open]'); await page.click('#close-result'); return; }
    await page.waitForFunction(i => [...document.querySelectorAll('.booking-steps li')].findIndex(li => li.classList.contains('current')) !== i, index);
  }
  throw new Error(`${id} flow did not reach payment`);
}
const dialogBox = page => page.locator('#booking-dialog').boundingBox();
const methods = page => page.locator('.payment-options').textContent();
try {
  await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); server.once('exit', code => reject(new Error(`Preview exited: ${code}`))); });
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  const errors = []; const alerts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => { alerts.push(dialog.message()); await dialog.accept(); });
  await page.addInitScript(() => { Math.random = () => .9; });
  await page.goto(`http://127.0.0.1:${port}`);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/desktop.png', fullPage: true });
  assert.equal(await page.locator('.category-card').count(), 7, 'home shows only the category menu');
  assert.equal(await page.locator('#provider-stage').isHidden(), true);
  await openProvider(page, 'nol');
  assert.equal(await page.locator('#provider-stage').isVisible(), true);
  await page.check('#mode-easy');
  await page.selectOption('#quantity', '2');
  await page.click('[data-calendar="product"][data-date="2026-12-13"]');
  assert.match(await page.locator('#product-session').textContent(), /17:00/);
  await page.click('#book-button');
  await page.waitForSelector('.queue-screen');
  await page.screenshot({ path: 'artifacts/queue.png', fullPage: true });
  await page.waitForSelector('#next-step');
  assert.match(await page.locator('.summary-info').textContent(), /2026.12.13/);
  await page.click('[data-calendar="window"][data-date="2026-12-12"]');
  await page.click('#next-step');
  await page.fill('#captcha-input', 'WRONGX');
  await page.press('#captcha-input', 'Enter');
  await page.waitForFunction(() => document.getElementById('captcha-error').textContent.includes('일치하지'));
  await page.click('#refresh-captcha');
  const captcha = await page.locator('.captcha-art').textContent();
  await page.fill('#captcha-input', captcha.toLowerCase());
  await page.press('#captcha-input', 'Enter');
  await page.waitForSelector('.captcha-overlay', { state: 'detached' });
  await page.click('.zone[data-zone="D"] text');
  assert.equal(await page.locator('[data-seat]').count(), 96);
  const nolControls = await page.locator('.seat-controls').boundingBox();
  const nolMap = await page.locator('.seat-map-area').boundingBox();
  assert.ok(nolControls.x > nolMap.x);
  await page.click('[data-seat="D-8-9"]');
  await page.click('[data-seat="D-8-11"]');
  assert.equal(await page.locator('#next-step').isEnabled(), true, 'scattered seats allowed unless adjacent mode enabled');
  await page.screenshot({ path: 'artifacts/nol-seat-selection.png', fullPage: true });
  await page.click('#next-step');
  await page.waitForSelector('#discount');
  assert.match(await page.locator('.summary-total').textContent(), /264,000/);
  await page.click('#previous-step');
  await page.waitForSelector('[data-seat="D-8-11"]');
  assert.equal(await page.locator('[data-hold]').count(), 0);
  await page.click('#next-step');
  await page.waitForSelector('#discount');
  await page.selectOption('#discount', '0.1');
  assert.match(await page.locator('.summary-total').textContent(), /237,600/);
  await page.click('#next-step');
  await page.check('input[name="delivery"][value="post"]');
  assert.match(await page.locator('.summary-total').textContent(), /241,100/);
  await page.click('#next-step');
  assert.equal(await page.locator('#next-step').isDisabled(), true);
  await page.check('input[name="payment"][value="bank"]');
  await page.check('#payment-agreement');
  await page.screenshot({ path: 'artifacts/nol-payment.png', fullPage: true });
  await page.click('#next-step');
  await page.waitForSelector('#result-dialog[open]');
  assert.match(await page.locator('#result-description').textContent(), /NOL.*9번.*11번/);
  assert.notEqual(await page.locator('#result-seat-time').textContent(), '—');
  assert.match(await page.locator('#result-badge').textContent(), /첫 기록/);
  await page.click('#close-result');
  await page.reload();
  await page.click('[data-view="history"]');
  assert.equal(await page.locator('.history-row').count(), 1);
  await page.click('[data-view="practice"]');
  await openProvider(page, 'yes24');
  await page.uncheck('#use-queue'); await page.uncheck('#use-captcha');
  await page.check('#mode-easy');
  await page.selectOption('#quantity', '2'); await page.check('#adjacent');
  await page.click('#book-button'); await page.waitForSelector('#next-step');
  await page.click('#next-step'); await page.click('.zone[data-zone="D"] text');
  const yesControls = await page.locator('.seat-controls').boundingBox(); const yesMap = await page.locator('.seat-map-area').boundingBox();
  assert.ok(yesControls.x < yesMap.x);
  await page.click('[data-seat="D-8-9"]'); await page.click('[data-seat="D-8-11"]');
  assert.equal(await page.locator('#next-step').isDisabled(), true);
  await page.click('[data-seat="D-8-9"]'); await page.click('[data-seat="D-8-12"]');
  await page.screenshot({ path: 'artifacts/yes24-seat-selection.png', fullPage: true });
  await page.click('#next-step'); await page.waitForSelector('#discount');
  assert.equal(await page.locator('.coupon-box').count(), 1);
  await page.click('#next-step'); await page.click('#next-step');
  await page.check('#payment-agreement'); await page.click('#next-step');
  await page.waitForSelector('#result-dialog[open]');
  assert.match(await page.locator('#result-description').textContent(), /YES24/);
  await page.click('#close-result');
  // Remaining providers: flow-specific steps, layouts and payment methods.
  await page.check('#mode-easy'); await page.selectOption('#quantity', '1'); await page.uncheck('#adjacent');
  await page.evaluate(() => { Math.random = () => .9; });
  await completeFlow(page, 'ticketlink', {
    seats: async p => { const c = await p.locator('.seat-controls').boundingBox(), m = await p.locator('.seat-map-area').boundingBox(); assert.ok(c.x < m.x, 'ticketlink zone list on the left'); },
    payment: async p => assert.match(await methods(p), /PAYCO/),
  });
  await completeFlow(page, 'melon', {
    seats: async p => { const c = await p.locator('.seat-controls').boundingBox(), m = await p.locator('.seat-map-area').boundingBox(); assert.ok(c.y + c.height <= m.y + 1, 'melon zone list above the map'); },
    price: async p => assert.equal(await p.locator('.coupon-box').count(), 1),
  });
  await completeFlow(page, 'coupang', {
    start: async p => { assert.ok((await dialogBox(p)).width <= 440, 'coupang uses a phone-sized window'); assert.equal(await p.locator('.booking-steps li').count(), 5); },
    date: async p => assert.equal(await p.locator('.date-cards button').count(), 2),
    review: async p => assert.match(await p.locator('.summary-info').textContent(), /모바일 티켓/),
    payment: async p => { assert.match(await methods(p), /쿠페이/); await p.screenshot({ path: 'artifacts/coupang-payment.png' }); },
  });
  await completeFlow(page, 'naver', {
    start: async p => assert.equal(await p.locator('.booking-steps li').count(), 4),
    payment: async p => assert.match(await methods(p), /Npay/),
  });
  await completeFlow(page, 'kream', {
    start: async p => { assert.equal(await p.locator('#booking-dialog').getAttribute('data-skin'), 'kream'); assert.equal(await p.locator('.booking-steps li').count(), 6); },
    date: async p => { assert.equal(await p.locator('#booking-dialog').getAttribute('data-skin'), 'ticketlink'); assert.match(await p.locator('#window-title').textContent(), /ticketlink.*KREAM/); },
    seats: async p => p.screenshot({ path: 'artifacts/kream-partner-seats.png' }),
  });
  assert.match(await page.locator('#result-description').textContent(), /KREAM/);
  // Fan-club pre-sale: one ticket per person, NOL-type window after verification.
  await page.selectOption('#quantity', '2');
  await openProvider(page, 'weverse');
  assert.equal(await page.locator('#quantity').inputValue(), '1');
  assert.equal(await page.locator('#quantity option[value="2"]').isDisabled(), true);
  await completeFlow(page, 'weverse', {
    start: async p => assert.equal(await p.locator('#booking-dialog').getAttribute('data-skin'), 'weverse'),
    date: async p => { assert.equal(await p.locator('#booking-dialog').getAttribute('data-skin'), 'nol'); assert.match(await p.locator('#window-title').textContent(), /NOL 티켓.*Weverse.*선예매/); },
  });
  const ballpark = async p => { assert.equal(await p.locator('.venue-overview.ballpark').count(), 1); await p.click('.zone[data-zone="B1"] text'); await p.click('[data-seat="B1-8-11"]'); };
  // SSG: mixed grades in one payment (table + cheering seats).
  await openProvider(page, 'ssg'); await page.selectOption('#quantity', '2');
  await completeFlow(page, 'ssg', {
    date: async p => assert.match(await p.locator('.date-cards').textContent(), /03\.27/),
    pick: async p => { await p.click('.zone[data-zone="T1"] text'); await p.click('[data-seat="T1-4-1"]'); await p.click('#all-sections'); await p.click('.zone[data-zone="B1"] text'); await p.click('[data-seat="B1-8-11"]'); },
    price: async p => { assert.match(await p.locator('.price-table').textContent(), /테이블석.*응원석/); assert.match(await p.locator('.summary-total').textContent(), /63,000/); },
  });
  await page.selectOption('#quantity', '1');
  await completeFlow(page, 'nc', {
    start: async p => assert.ok((await dialogBox(p)).width <= 440),
    pick: async p => { assert.match(await p.locator('.section-list').textContent(), /원/); await ballpark(p); },
    price: async p => assert.match(await p.locator('.form-section').textContent(), /가격으로 고정/),
    review: async p => assert.match(await p.locator('.summary-info').textContent(), /스마트 티켓/),
    payment: async p => assert.match(await methods(p), /토스페이.*퀵계좌이체/),
  });
  await completeFlow(page, 'lotte', {
    pick: async p => { const c = await p.locator('.seat-controls').boundingBox(), m = await p.locator('.seat-map-area').boundingBox(); assert.ok(c.x > m.x); await ballpark(p); },
  });
  // Discount products: no seat map, seats are auto-assigned from the chosen product's pool.
  await completeFlow(page, 'timeticket', {
    option: async p => { assert.equal(await p.locator('[data-seat]').count(), 0); assert.match(await p.locator('.option-list').textContent(), /타임특가.*40%/); },
    review: async p => { assert.match(await p.locator('.summary-info').textContent(), /(왼쪽|오른쪽) 블록/); assert.match(await p.locator('.summary-total').textContent(), /33,000/); },
  });
  await completeFlow(page, 'lticket', {
    delivery: async p => assert.match(await p.locator('.summary-info').textContent(), /R석/),
    payment: async p => { assert.match(await p.locator('.summary-total').textContent(), /92,400/); await p.screenshot({ path: 'artifacts/lticket-payment.png' }); },
  });
  await page.click('[data-view="history"]');
  assert.equal(await page.locator('.history-row').count(), 13);
  await page.click('[data-view="practice"]');
  await openProvider(page, 'yes24');
  // A failure after clicking seat completion must return to the seat step.
  await page.check('#mode-normal'); await page.selectOption('#quantity', '1');
  await page.click('#book-button'); await page.waitForSelector('#next-step');
  await page.click('#next-step'); await page.click('.zone[data-zone="D"] text');
  await page.click('[data-seat="D-8-11"]'); await page.evaluate(() => { Math.random = () => .01; });
  await page.click('#next-step');
  await page.waitForFunction(() => document.getElementById('seat-message')?.textContent.includes('이미 선택된'));
  assert.equal(await page.locator('#next-step').isDisabled(), true);
  assert.ok(alerts.some(message => message.includes('이미 선택된')));
  await page.click('#close-booking');
  assert.equal(await page.locator('#booking-dialog').isVisible(), false);
  assert.equal(await page.locator('#mode-easy').isEnabled(), true);
  await page.click('#book-button');
  await page.waitForSelector('#booking-dialog[open]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#mode-easy').isEnabled(), true);
  // Real-venue layouts: each draws its own SVG map, and a zone opens that section's seat grid.
  await page.check('#mode-easy'); await page.evaluate(() => { Math.random = () => .9; });
  for (const [id, venue, zone, seat, count, name] of [
    ['nol', 'kspo', '38', '38-6-11', 72, /KSPO DOME/], ['yes24', 'sejong', '3A', '3A-7-13', 98, /세종문화회관/],
    ['ssg', 'landers', 'OFR', 'OFR-8-13', 112, /랜더스필드/], ['lotte', 'sajik', 'OR', 'OR-8-15', 128, /사직야구장/],
  ]) {
    await completeFlow(page, id, {
      venue, start: async p => assert.match(await p.locator('.summary-show').textContent(), name),
      pick: async p => {
        assert.ok(await p.locator('.venue-overview .zone').count() > 10, `${venue} draws its zones`);
        await p.screenshot({ path: `artifacts/venue-${venue}.png` });
        await p.click(`.zone[data-zone="${zone}"] text`); assert.equal(await p.locator('[data-seat]').count(), count, `${venue}/${zone} seats`); await p.click(`[data-seat="${seat}"]`);
      },
    });
  }
  await page.selectOption('#venue', 'ballpark');
  assert.equal(await page.locator('#venue option').count(), 9);
  await openProvider(page, 'timeticket'); assert.equal(await page.locator('#venue-label').isHidden(), true, 'auto-assign providers keep their venue');
  // Train, cinema and football providers: their own seat naming and layouts.
  const pickSeat = (zone, seat, count, label) => async p => {
    await p.click(`.zone[data-zone="${zone}"] text`); assert.equal(await p.locator('[data-seat]').count(), count, zone);
    assert.equal(await p.locator(`[data-seat="${seat}"]`).getAttribute('title'), label); await p.click(`[data-seat="${seat}"]`);
  };
  await completeFlow(page, 'korail', {
    date: async p => assert.match(await p.locator('#window-session').textContent(), /KTX 101/),
    pick: async p => { assert.equal(await p.locator('.venue-overview.train .zone').count(), 8); await p.screenshot({ path: 'artifacts/venue-ktx.png' }); await pickSeat('C8', 'C8-14-3', 56, '8호차 14C')(p); assert.equal(await p.locator('.seat-grid .aisle').count(), 14); },
    review: async p => assert.match(await p.locator('.summary-info').textContent(), /8호차 14C/),
  });
  await completeFlow(page, 'cgv', { venue: 'yongsan', pick: async p => { await p.screenshot({ path: 'artifacts/venue-yongsan.png' }); await pickSeat('R', 'R-16-5', 96, 'P열 29번')(p); }, price: async p => assert.match(await p.locator('.price-table').textContent(), /P열 29번.*22,000/) });
  await openProvider(page, 'megabox'); assert.equal(await page.locator('#venue option').count(), 2);
  await completeFlow(page, 'megabox', { pick: pickSeat('R', 'R-12-3', 48, 'L열 21번') });
  await completeFlow(page, 'playkfa', { pick: async p => { await p.screenshot({ path: 'artifacts/venue-kfa.png' }); await pickSeat('220', '220-6-13', 84, '2층 220구역 6열 13번')(p); }, price: async p => assert.match(await p.locator('.price-table').textContent(), /레드석/) });
  // Ten more providers: baseball/postseason maps, bus cabin, slot bookings, lottery.
  const reservedPick = id => async p => {
    const [seat] = venues[id].reserved, zone = seat.slice(0, seat.indexOf('-'));
    if (await p.locator('.venue-overview').count()) await p.click(`.zone[data-zone="${zone}"] text`);
    await p.click(`[data-seat="${seat}"]`);
  };
  const summary = p => p.locator('.summary-info').textContent();
  await completeFlow(page, 'tlbaseball', { pick: async p => { assert.equal(await p.locator('.venue-overview.ballpark').count(), 1); await reservedPick('jamsil')(p); }, payment: async p => assert.match(await methods(p), /PAYCO/) });
  await completeFlow(page, 'nolps', { venue: 'sajik', pick: reservedPick('sajik'), price: async p => assert.match(await p.locator('.price-table').textContent(), /외야석/) });
  const busPick = (count, seat, label) => async p => {
    assert.equal(await p.locator('.venue-overview').count(), 0, 'a single cabin opens on its seat grid');
    assert.equal(await p.locator('[data-seat]').count(), count); assert.equal(await p.locator(`[data-seat="${seat}"]`).getAttribute('title'), label); await p.click(`[data-seat="${seat}"]`);
  };
  await completeFlow(page, 'tmoney', { pick: async p => { await p.screenshot({ path: 'artifacts/venue-bus.png' }); await busPick(30, 'BUS-10-3', '28번 좌석')(p); }, review: async p => assert.match(await summary(p), /28번 좌석/) });
  await completeFlow(page, 'tmoney', { venue: 'busPremium', pick: busPick(21, 'BUS-7-3', '21번 좌석') });
  const slotFlow = (id, title, check) => completeFlow(page, id, {
    start: async p => assert.equal(await p.locator('#venue-label').isHidden(), true),
    option: async p => { assert.equal(await p.locator('[data-seat]').count(), 0); assert.match(await p.locator('.booking-main').textContent(), title); },
    ...check,
  });
  await slotFlow('palace', /회차를 고르면/, { review: async p => assert.match(await summary(p), /19:00 회차 입장/) });
  await slotFlow('qnet', /시험장/, { review: async p => { assert.match(await summary(p), /서울 강남 시험장 \d+번 좌석/); assert.match(await summary(p), /수험표/); }, payment: async p => assert.match(await p.locator('.summary-total').textContent(), /19,400/) });
  await slotFlow('course', /장바구니/, { payment: async p => { assert.match(await p.locator('.booking-main').textContent(), /비용 없음/); assert.equal(await p.locator('.payment-options').count(), 0); } });
  await slotFlow('knps', /대피소/, { review: async p => assert.match(await summary(p), /세석대피소/) });
  await slotFlow('catchtable', /방문 시간/, { start: async p => assert.ok((await dialogBox(p)).width <= 440), review: async p => assert.match(await summary(p), /점심 12:00/) });
  await slotFlow('seoulyeyak', /빈 코트/, { review: async p => assert.match(await summary(p), /06:00~08:00 · \d+번 코트/) });
  await slotFlow('eplus', /추첨/, { payment: async p => assert.match(await methods(p), /편의점 결제/) });
  await completeFlow(page, 'sac', { pick: async p => { await p.screenshot({ path: 'artifacts/venue-sac-opera.png' }); await reservedPick('sacOpera')(p); } });
  await completeFlow(page, 'sac', { venue: 'sacConcert', pick: reservedPick('sacConcert') });
  await completeFlow(page, 'lgart', { start: async p => assert.equal(await p.locator('#venue-label').isHidden(), true), pick: reservedPick('lgart') });
  await completeFlow(page, 'lottecinema', { venue: 'lotteSuper', pick: reservedPick('lotteSuper') });
  await completeFlow(page, 'cpkleague', { pick: async p => { await p.screenshot({ path: 'artifacts/venue-kleague.png' }); await reservedPick('kleagueSeoul')(p); } });
  await completeFlow(page, 'tlbaseball', { venue: 'gwangju', pick: async p => { await p.screenshot({ path: 'artifacts/venue-gwangju.png' }); await reservedPick('gwangju')(p); } });
  await completeFlow(page, 'nolps', { venue: 'suwon', start: async p => assert.match(await p.locator('.summary-show').textContent(), /수원 KT위즈파크/), pick: reservedPick('suwon') });
  await completeFlow(page, 'ticketmaster', { start: async p => assert.match(await p.locator('.member-card').textContent(), /프리세일 코드 VF\d{6}/), pick: reservedPick('usArena') });
  await slotFlow('festival', /입장번호/, { review: async p => assert.match(await summary(p), /스탠딩 A구역 입장번호 \d+번/) });
  await slotFlow('jejuair', /특가 좌석/, { review: async p => assert.match(await summary(p), /7C901 07:00 → 08:10 · 탑승객 \d+/) });
  await slotFlow('snkrs', /드로우/, { review: async p => assert.match(await summary(p), /240mm/) });
  await slotFlow('fansign', /당첨 확률/, { payment: async p => assert.match(await p.locator('.summary-total').textContent(), /18,000/) });
  // Main screen categories: baseball sites live in their own group.
  await page.click('#menu-back');
  assert.equal(await page.locator('.category-card:visible').count(), 7);
  await page.screenshot({ path: 'artifacts/home.png' });
  await page.click('[data-category="baseball"]');
  assert.equal(await page.locator('#provider-tabs button[data-provider]:visible').count(), 5);
  assert.match(await page.locator('#menu-title').textContent(), /야구/);
  await page.screenshot({ path: 'artifacts/category-baseball.png' });
  await page.click('#menu-back');
  // Security code follows the real site: on for NOL/멜론/티켓링크, off for cinemas, buses, airlines and overseas sites.
  for (const id of ['melon', 'ticketlink', 'tlbaseball']) assert.equal(captchaDefaults[id], true, id + ' shows a security code');
  for (const id of ['cgv', 'megabox', 'korail', 'tmoney', 'jejuair', 'ticketmaster', 'qnet']) assert.equal(captchaDefaults[id], false, id + ' has no security code');
  await openProvider(page, 'yes24'); await page.check('#mode-normal'); assert.equal(await page.isChecked('#use-captcha'), false);
  await page.check('#mode-hard'); assert.equal(await page.isChecked('#use-captcha'), true, 'YES24 shows it only in 매크로급');
  await page.check('#mode-easy');
  // Home tools: search jumps straight to a provider; recent practice shows up as a shortcut.
  await page.click('#menu-back');
  assert.ok(await page.locator('#recent-list [data-jump]').count() > 0, 'recent shortcut');
  await page.fill('#provider-search', '멜론');
  assert.equal(await page.locator('#category-chips').isHidden(), true);
  await page.click('#search-results [data-jump="melon"]');
  assert.equal(await page.locator('#provider-stage').isVisible(), true);
  assert.equal(await page.locator('button[data-provider="melon"]').getAttribute('aria-pressed'), 'true');
  await page.click('#menu-back'); await page.fill('#provider-search', 'zzzz');
  assert.match(await page.locator('.search-empty').textContent(), /맞는 예매처가 없어요/);
  await page.fill('#provider-search', '');
  // Open-on-the-dot: early clicks are refused, the button opens at the next 10-second mark.
  await openProvider(page, 'nol'); await page.uncheck('#use-captcha'); await page.check('#open-clock');
  await page.waitForSelector('#book-button.not-open');
  await page.click('#book-button');
  assert.match(await page.locator('#date-note').textContent(), /오픈 전/);
  assert.equal(await page.locator('#booking-dialog').isVisible(), false);
  await page.waitForSelector('#book-button:not(.not-open)', { timeout: 25000 });
  await page.click('#book-button'); await page.waitForSelector('#booking-dialog[open]');
  await page.click('#close-booking'); await page.uncheck('#open-clock');
  // History stats.
  await page.click('[data-view="history"]');
  assert.match(await page.locator('#history-stats').textContent(), /성공률/);
  await page.screenshot({ path: 'artifacts/history-stats.png', fullPage: true });
  await page.click('[data-view="practice"]');
  // Keyboard: a focused zone opens with Enter.
  await openProvider(page, 'nol'); await page.uncheck('#use-captcha'); await page.selectOption('#venue', 'arena');
  await page.click('#book-button'); await page.waitForSelector('#next-step'); await page.click('#next-step');
  await page.focus('.zone[data-zone="B"]'); await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-seat]').count(), 96);
  await page.click('#close-booking');
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  mobile.on('pageerror', error => errors.push(error.message));
  await mobile.goto(`http://127.0.0.1:${port}`);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mobile.screenshot({ path: 'artifacts/mobile.png', fullPage: true });
  await mobile.screenshot({ path: 'artifacts/mobile-home.png', fullPage: true });
  await openProvider(mobile, 'nol');
  await mobile.uncheck('#use-queue'); await mobile.uncheck('#use-captcha');
  await mobile.click('#book-button'); await mobile.waitForSelector('#next-step'); await mobile.click('#next-step');
  await mobile.click('.zone[data-zone="D"] text');
  assert.equal(await mobile.locator('[data-seat]').count(), 96);
  assert.equal(await mobile.locator('#booking-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await mobile.click('#close-booking');
  await openProvider(mobile, 'coupang'); await mobile.click('#book-button'); await mobile.waitForSelector('#access-confirm');
  assert.equal(await mobile.locator('#booking-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await mobile.screenshot({ path: 'artifacts/mobile-coupang.png' });
  const denied = await browser.newPage();
  await denied.addInitScript(() => { Storage.prototype.getItem = () => { throw new Error('blocked'); }; Storage.prototype.setItem = () => { throw new Error('blocked'); }; });
  await denied.goto(`http://127.0.0.1:${port}`);
  assert.equal(await denied.locator('button[data-provider]').count(), 36);
  assert.equal(await denied.locator('#account-button').isHidden(), true, 'login hidden without Supabase config');
  assert.match(await (await fetch(`http://127.0.0.1:${port}/config.js`)).text(), /supabaseConfig = null/);
  for (const path of ['/.git/config', '/package.json', '/app.js/../../.git/config']) assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 404);
  assert.deepEqual(errors, []);
  console.log('PASS: all 36 provider flows (categories, classical halls, K League, Verified Fan code, standing entry numbers, flight fares, draws, postseason, bus cabins, slot bookings, lottery, train cars, cinema halls, A-match, membership, handoff, fan-club, review, auto-assign, dynamic pricing, mixed grades), queue, CAPTCHA retry, date changes, seat concurrency, scattered/adjacent selection, discount/shipping totals, payment agreement, history, Escape cleanup, real-venue maps, zone keyboard access, mobile, blocked storage');
} finally { await browser?.close(); server.kill(); }
