import { venues, difficulties, createSeats, validSelection, compete, hasAvailability, autoAssign, demandPrice } from './lib/simulation.js';
import { venueGroups, shapePath, shapeCenter } from './lib/venues.js';
import { providers, categories, captchaLevels, captchaNotes, eventOf, calendar, paymentMethods, seatStep, gateStep, initialDelivery } from './lib/providers.js';
const $ = id => document.getElementById(id);
const STORAGE_KEY = 'frontrow-history-v1';
const state = { provider: 'nol', date: eventOf(providers.nol).dates[0].id, phase: 'idle', step: 0, section: null, selected: [], taken: new Set(), seats: [], locked: {}, run: 0, started: 0, elapsed: 0, seatTime: null, firstClick: null, failures: 0, holdStarted: null, captcha: '', captchaError: '', discount: 0, delivery: 'venue', payment: 'card', agreed: false, queue: 0, venueChoice: {}, category: null, picked: false };
let clock, competitors, queueTimer;
const provider = () => providers[state.provider];
const event = () => eventOf(provider());
const eventKey = () => provider().event || 'concert';
// Wording that depends on what is being booked (show, match, train, film).
const TERMS = {
  show: { day: '관람일', session: '회차', item: '1회', schedule: '관람일과 회차', tag: '연습용 가상 공연', place: '공연장', sub: '가상 공연', price: ['할인 선택', '일반 · 할인 없음', '연습용 10% 할인'] },
  sport: { day: '경기일', session: '경기', item: '1경기', schedule: '경기 일정', tag: '연습용 가상 경기', place: '경기장', sub: '가상 경기', price: ['권종 선택', '일반', '연습용 할인 권종 (10%)'] },
  train: { day: '출발일', session: '열차', item: '', schedule: '출발일과 열차', tag: '연습용 가상 열차', place: '열차', sub: '가상 열차', price: ['할인 선택', '어른', '연습용 할인 (10%)'] },
  bus: { day: '출발일', session: '배차', item: '', schedule: '출발일과 배차', tag: '연습용 가상 배차', place: '버스', sub: '가상 배차', price: ['할인 선택', '어른', '연습용 할인 (10%)'] },
  slot: { day: '이용일', session: '일정', item: '', schedule: '이용일', tag: '연습용 가상 일정', place: '장소', sub: '가상 일정', option: '항목', price: ['할인 선택', '일반', '연습용 할인 (10%)'] },
  flight: { day: '탑승일', session: '구간', item: '', schedule: '탑승일', tag: '연습용 가상 항공편', place: '항공편', sub: '가상 항공편', option: '항공편', price: ['할인 선택', '성인', '연습용 할인 (10%)'] },
  movie: { day: '관람일', session: '상영 시간', item: '', schedule: '관람일과 상영 시간', tag: '연습용 가상 상영', place: '상영관', sub: '가상 상영', price: ['관람 인원/할인', '일반', '연습용 할인 (10%)'] },
};
const terms = () => ({ option: '상품', ...TERMS[event().kind || 'show'], ...event().terms });
const sessionText = () => `${terms().item ? `${terms().item} · ` : ''}${currentDate().time}`;
// Auto-assign products are tied to their default venue's sections, so those providers keep it.
const venueChoices = () => (provider().options ? [event().venue] : provider().venues || venueGroups[eventKey()]);
// Providers with their own venue list (cinema chains) remember their choice separately.
const venueKey = () => (provider().venues ? provider().id : eventKey());
const place = () => { const choices = venueChoices(), chosen = state.venueChoice[venueKey()]; return venues[choices.includes(chosen) ? chosen : choices[0]]; };
const kind = () => provider().flow[state.step];
const seatPhase = () => ['seats', 'option'].includes(kind());
const hasStep = name => provider().flow.includes(name);
const bookLabel = () => provider().bookLabel || '예매하기';
const maxQuantity = () => provider().maxQuantity || 2;
const deliveryLabel = () => provider().receipt || ({ venue: '현장수령', post: '배송 (가상 주소)', mobile: '모바일 티켓 (연습)', smart: '스마트 티켓 (연습)' })[state.delivery];
// Gate steps (partner handoff, fan-club check) switch the window to the partner's booking UI once passed.
const skin = () => provider().partner && state.step > gateStep(provider()) ? provider().partner : provider().id;
const windowTitle = () => skin() === provider().id ? `${provider().brand} · ${provider().kind} 예매 연습` : `${providers[skin()].brand} · ${provider().brand} ${provider().kind === '선예매형' ? '선예매' : '제휴 예매'} 연습`;
const currentDate = () => event().dates.find(d => d.id === state.date) || event().dates[0];
const seconds = ms => ms === null ? '—' : `${(ms / 1000).toFixed(1)}초`;
const grade = seat => place().grades[seat.grade];
const section = id => place().sections.find(s => s.id === id);
const sectionName = s => s.name || `${s.id}구역`;
const livePrice = seat => provider().dynamicPricing ? demandPrice(grade(seat).price, state.seats, state.taken, seat.section) : grade(seat).price;
const price = seat => state.locked[seat.id] ?? livePrice(seat);
const money = value => `${value.toLocaleString('ko-KR')}원`;
const seatLabel = seat => (place().seatLabel ? place().seatLabel(seat, section(seat.section)) : `${section(seat.section)?.name || `${seat.section}구역`} ${seat.row}열 ${seat.number}번`);
const selectedSeats = () => state.selected.map(id => state.seats.find(s => s.id === id)).filter(Boolean);
const config = () => difficulties[state.difficulty];
const selectionValid = () => validSelection(state.selected, state.seats, state.taken, state.quantity, state.adjacent);
const currentOption = () => provider().options?.find(o => o.id === state.option);
const optionLeft = option => available().filter(s => option.sections.includes(s.section)).length;
const paymentAccount = id => ({ card: ['카드사', '연습 카드 (가상)'], bank: ['입금은행', '연습 은행 (가상)'] })[id] || ['결제 계정', '연습 간편결제 계정 (가상)'];
function readHistory() {
  try {
    const records = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(records) ? records.filter(r => r && Number.isFinite(r.elapsed) && typeof r.seats === 'string' && typeof r.date === 'string' && Object.hasOwn(difficulties, r.difficulty)).slice(0, 30).map(r => ({ ...r, id: UUID.test(r.id) ? r.id : crypto.randomUUID() })) : [];
  } catch { return []; }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let history = readHistory();
const BEST_KEY = 'frontrow-best-v1';
function readBest() { try { const v = JSON.parse(localStorage.getItem(BEST_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } }
let best = readBest();
const pad = n => String(n).padStart(2, '0');
const clockText = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${Math.floor(d.getMilliseconds() / 100)}`; };
let sync = null, user = null;
function saveHistory() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(history)); return true; } catch { return false; } }
const syncStatus = text => { $('sync-status').textContent = text; };
const syncFailed = () => syncStatus('클라우드 동기화에 실패했습니다. 기록은 이 브라우저에 남아 있습니다.');
function clearTimers() { clearInterval(clock); clearInterval(competitors); clearInterval(queueTimer); }
function setSettingsLocked(locked) {
  document.querySelectorAll('.practice-settings input,.practice-settings select,button[data-provider],button[data-jump]').forEach(el => { el.disabled = locked; });
  $('book-button').disabled = locked; if (!locked) syncQuantity();
}
function syncQuantity() {
  const two = $('quantity').querySelector('option[value="2"]');
  two.disabled = maxQuantity() < 2; if (two.disabled && $('quantity').value === '2') $('quantity').value = '1';
}
// Main screen: category cards first; a category opens its providers; a provider opens the practice stage.
function renderTabs() {
  const list = Object.values(providers), current = categories.find(c => c.id === state.category);
  $('category-chips').innerHTML = categories.map((c, n) => `<button class="category-card glass" data-category="${c.id}" style="--tint:${c.tint};--i:${n}"><span class="category-count"><b>${c.ids.length}</b>곳</span><strong>${c.label}</strong><p>${c.desc}</p><span class="category-sites">${c.ids.map(id => `<i>${providers[id].name}</i>`).join('')}</span></button>`).join('');
  $('provider-tabs').innerHTML = categories.map(c => `<div class="provider-grid" data-group="${c.id}" ${c === current ? '' : 'hidden'}>${c.ids.map((id, n) => { const p = providers[id]; return `<button data-provider="${p.id}" aria-pressed="false" style="--i:${n}"><strong>${p.name}</strong><span>${p.kind}</span><i>→</i></button>`; }).join('')}</div>`).join('');
  $('category-chips').hidden = $('menu-heading').hidden = $('home-tools').hidden = Boolean(current);
  $('menu-category').hidden = !current; $('provider-stage').hidden = !(current && state.picked);
  if (current) { $('menu-title').textContent = current.label; $('menu-desc').textContent = `${current.desc} · ${current.ids.length}곳`; }
  $('provider-count').textContent = $('provider-total').textContent = list.length;
  // Each field has its own scene; cards rise in only when a menu opens, not on every provider click.
  const scene = current?.id || 'home', fresh = document.body.dataset.scene !== scene;
  $('category-chips').classList.toggle('fresh', fresh); $('provider-tabs').classList.toggle('fresh', fresh);
  if (current && state.picked) document.body.dataset.picked = ''; else delete document.body.dataset.picked;
  renderSearch();
  if (fresh) { document.body.dataset.scene = scene; const el = $('scene'); el.classList.remove('enter'); void el.offsetWidth; el.classList.add('enter'); }
}
const norm = text => String(text || '').toLowerCase().replace(/\s+/g, '');
const categoryLabel = p => categories.find(c => c.id === p.category)?.label || '';
function renderSearch() {
  const q = norm($('provider-search').value), home = !state.category, res = $('search-results');
  const hits = q ? Object.values(providers).filter(p => norm([p.name, p.brand, p.kind, p.id, categoryLabel(p), p.description].join(' ')).includes(q)) : [];
  res.hidden = !(home && q); if (home) $('category-chips').hidden = Boolean(q);
  if (!q) { res.replaceChildren(); return; }
  if (hits.length) res.innerHTML = `<div class="provider-grid">${hits.map(p => `<button data-jump="${p.id}"><strong>${p.name}</strong><span>${categoryLabel(p)} · ${p.kind}</span><i>→</i></button>`).join('')}</div>`;
  else { const empty = document.createElement('p'); empty.className = 'search-empty'; empty.textContent = `'${$('provider-search').value.trim()}'에 맞는 예매처가 없어요. 다른 이름으로 찾아보세요.`; res.replaceChildren(empty); }
}
function renderRecent() {
  const ids = [...new Set(history.map(r => r.provider))].filter(id => providers[id]).slice(0, 4);
  $('recent-list').innerHTML = ids.length ? `<span>최근 연습</span>${ids.map(id => `<button data-jump="${id}">${providers[id].name}</button>`).join('')}` : '';
}
// Open-on-the-dot practice: a server clock, and the button only opens at the next 10-second mark.
function scheduleOpen() { state.openAt = Math.ceil((Date.now() + 8000) / 10000) * 10000; }
function tickClock() {
  const on = $('open-clock').checked; $('server-clock').hidden = !on;
  if (!on) return;
  const now = Date.now(); $('clock-now').textContent = clockText(now);
  if (state.phase !== 'idle') return;
  if (!state.openAt || now - state.openAt > 30000) scheduleOpen();
  const left = state.openAt - now, at = clockText(state.openAt).slice(0, 8);
  $('clock-open').textContent = left > 0 ? `${at} 오픈 · ${(left / 1000).toFixed(1)}초 남음` : `${at} 오픈됨 · 지금 누르세요!`;
  $('book-button').classList.toggle('not-open', left > 0); $('book-button').textContent = left > 0 ? '오픈 전' : bookLabel();
}
setInterval(tickClock, 50);
// The security code defaults to what the real site does; 1 = only rare sales, so it shows up in 매크로급 only.
function applyCaptchaDefault() {
  const level = captchaLevels[state.provider] ?? 0, mode = document.querySelector('input[name=difficulty]:checked')?.value;
  $('use-captcha').checked = level === 2 || (level === 1 && mode === 'hard');
  $('captcha-note').textContent = captchaNotes[level];
}
// Mode picker: the same three criteria shown side by side for each mode.
function renderModes() {
  const top = { queue: difficulties.hard.queue, speed: difficulties.hard.batch / difficulties.hard.interval, fail: difficulties.hard.failure };
  const bar = (name, value, text) => `<span class="mode-meter"><em>${name}</em><span><i style="width:${Math.max(6, Math.round(value * 100))}%"></i></span><b>${text}</b></span>`;
  $('mode-picker').innerHTML = Object.entries(difficulties).map(([id, d]) => `<label class="mode-card" data-mode="${id}"><input type="radio" name="difficulty" id="mode-${id}" value="${id}" ${id === 'normal' ? 'checked' : ''}><span class="mode-head"><strong>${d.label}</strong><small>${d.desc}</small></span>${bar('대기열', d.queue / top.queue, `${d.queue.toLocaleString('ko-KR')}명`)}${bar('선점 속도', (d.batch / d.interval) / top.speed, `${(d.interval / 1000).toFixed(1)}초마다 ${d.batch}석`)}${bar('결제 실패', d.failure / top.fail, `${Math.round(d.failure * 100)}%`)}</label>`).join('');
}
function renderProduct() {
  const e = event(), p = provider();
  if (!e.dates.some(d => d.id === state.date)) state.date = e.dates[0].id;
  Object.assign(document.body.dataset, { provider: state.provider, event: p.event || 'concert' });
  document.querySelectorAll('button[data-provider]').forEach(el => { el.classList.toggle('selected', el.dataset.provider === state.provider); el.setAttribute('aria-pressed', el.dataset.provider === state.provider); });
  $('product-brand').textContent = p.brand;
  $('provider-kind').textContent = p.kind;
  $('provider-description').textContent = p.description;
  $('provider-source').hidden = !p.sources.length; if (p.sources.length) $('provider-source').href = p.sources[0];
  $('product-mode').textContent = `${p.kind} 예매 연습 화면`;
  $('howto-flow').textContent = state.picked && state.category ? `${p.steps.join(' → ')}.` : '일정 → 좌석(또는 회차·시험장·사이즈) → 확인 → 가상 결제.';
  $('date-note').textContent = $('open-clock').checked ? '정각이 되면 예매 버튼을 누르세요. 일찍 누르면 오픈 전 안내가 나옵니다.' : `3초 후 연습용 ${p.kind} 예매창이 열립니다.`;
  $('event-title').textContent = e.title; $('event-sub').textContent = `${terms().sub} · ${place().name}`;
  [['poster-top', 0], ['poster-main', 1]].forEach(([id, i]) => { $(id).innerHTML = e.poster[i]; });
  $('poster-bottom').innerHTML = `${e.poster[2].split('<br>')[0]}<br>${place().en}`;
  const choices = venueChoices();
  $('venue').innerHTML = choices.map(id => `<option value="${id}" ${venues[id] === place() ? 'selected' : ''}>${venues[id].name}${venues[id].fictional ? ' (기본 · 가상)' : ''}</option>`).join('');
  $('venue-label').hidden = choices.length < 2; $('venue-label-text').textContent = terms().place;
  $('info-venue').textContent = place().name; $('info-period').textContent = e.period; $('info-duration').textContent = e.duration; $('info-age').textContent = e.age;
  $('info-price').innerHTML = Object.values(place().grades).map(g => `<b>${g.label}</b> ${money(g.price)}`).join('<br>') + (p.dynamicPricing ? '<br><span class="gray">판매율에 따라 가격 변동 (연습)</span>' : '');
  $('info-limit').textContent = `${e.unit}당 최대 ${maxQuantity()}매`;
  $('session-heading').textContent = `${terms().session} 선택`; $('date-heading').textContent = `${terms().day} 선택`;
  $('training-tag').textContent = terms().tag;
  $('book-button').textContent = bookLabel();
  $('product-calendar').innerHTML = calendar(state.date, 'product', e);
  const date = currentDate();
  $('product-session').textContent = sessionText(); $('date-summary').textContent = `${date.label} ${date.time}`;
  syncQuantity();
}
function changeDate(id) {
  if (state.date !== id) { state.date = id; state.section = null; state.selected = []; state.seatTime = null; state.holdStarted = null; state.discount = 0; }
  renderProduct(); if ($('booking-dialog').open) renderWindow();
}
function totals() { const ticket = selectedSeats().reduce((sum, seat) => sum + price(seat), 0); return { ticket, discount: Math.floor(ticket * state.discount), shipping: state.delivery === 'post' ? 3500 : 0 }; }
function total() { const t = totals(); return t.ticket - t.discount + t.shipping; }
function resetSeats() {
  state.seats = createSeats(Math.random, place()); state.taken = new Set(state.seats.filter(s => s.roll < config().initialTaken).map(s => s.id));
  place().reserved.forEach(id => state.taken.delete(id)); state.selected = []; state.section = null; state.seatTime = null; state.holdStarted = null; state.locked = {};
}
function releaseHold() { state.seatTime = null; state.discount = 0; state.holdStarted = null; state.locked = {}; if (provider().flow[seatStep(provider())] === 'option') state.selected = []; }
async function start() {
  if (state.phase !== 'idle') return;
  const openMode = $('open-clock').checked;
  if (openMode) {
    if (!state.openAt) scheduleOpen();
    const left = state.openAt - Date.now();
    if (left > 0) { state.earlyClicks = (state.earlyClicks || 0) + 1; $('date-note').textContent = `아직 오픈 전입니다 (${(left / 1000).toFixed(1)}초 남음). 정각에 눌러 주세요.`; return; }
  }
  const reaction = openMode ? Date.now() - state.openAt : null, early = openMode ? state.earlyClicks || 0 : 0;
  clearTimers(); state.run++;
  Object.assign(state, { phase: 'countdown', step: 0, selected: [], message: '', started: 0, elapsed: 0, seatTime: null, firstClick: null, failures: 0, holdStarted: null, discount: 0, delivery: initialDelivery(provider()), payment: paymentMethods(provider())[0][0], agreed: false, accessConfirmed: false, reviewConfirmed: false, captchaPassed: false, captchaError: '', option: null, memberCode: `${provider().codePrefix || 'WV'}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`, memberError: '', difficulty: document.querySelector('input[name=difficulty]:checked').value, quantity: Math.min(Number($('quantity').value), maxQuantity()), adjacent: $('adjacent').checked, reaction, early });
  $('book-button').classList.remove('not-open');
  setSettingsLocked(true); const run = state.run;
  if (!openMode) for (let i = 3; i > 0; i--) { $('book-button').textContent = `${i}초 후 예매창 열림`; await new Promise(resolve => setTimeout(resolve, 1000)); if (run !== state.run) return; }
  resetSeats(); state.started = performance.now();
  state.phase = $('use-queue').checked ? 'queue' : 'booking';
  $('booking-dialog').showModal(); renderWindow();
  clock = setInterval(() => {
    state.elapsed = performance.now() - state.started;
    document.querySelectorAll('[data-elapsed]').forEach(el => { el.textContent = seconds(state.elapsed); });
    if (state.holdStarted !== null) {
      const remaining = Math.max(0, 180 - Math.floor((performance.now() - state.holdStarted) / 1000));
      document.querySelectorAll('[data-hold]').forEach(el => { el.textContent = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`; });
      if (!remaining) { releaseHold(); state.selected = []; state.step = seatStep(provider()); state.reviewConfirmed = false; state.agreed = false; renderWindow(); startCompetition(); window.alert('연습용 좌석 유지시간이 초과되었습니다. 좌석을 다시 선택해주세요.'); }
    }
  }, 100);
  if (state.phase === 'queue') {
    const initial = config().queue, steps = config().queueSteps; state.queue = initial; renderWindow(); let progress = 0;
    queueTimer = setInterval(() => { if (++progress >= steps) { clearInterval(queueTimer); state.phase = 'booking'; renderWindow(); } else { state.queue = Math.ceil(initial * (1 - progress / steps)); renderWindow(); } }, 700);
  }
}
function cancel() {
  clearTimers(); state.run++; state.phase = 'idle'; state.openAt = null; state.earlyClicks = 0; state.holdStarted = null; if ($('booking-dialog').open) $('booking-dialog').close();
  setSettingsLocked(false); renderProduct();
}
function nextDisabled() {
  return state.phase !== 'booking' || (kind() === 'seats' && !selectionValid()) || (kind() === 'payment' && !state.agreed)
    || (kind() === 'option' && (!currentOption() || !hasAvailability(state.seats, state.taken, state.quantity, state.adjacent, currentOption().sections)))
    || (['membership', 'handoff', 'fanclub'].includes(kind()) && !state.accessConfirmed) || (kind() === 'review' && !state.reviewConfirmed);
}
function nextLabel() {
  if (state.phase === 'checking') return '확인 중…';
  return { seats: provider().seatAction, option: provider().seatAction, membership: '확인하고 시작', handoff: '제휴 예매창 열기', fanclub: provider().gate?.action || '선예매 입장', payment: '가상 결제 완료' }[kind()] || provider().nextAction;
}
function sidebar() {
  const date = currentDate(), t = totals();
  const rows = [
    ['일시', `${date.label}<br>${date.time}`],
    [`선택좌석<br>(${state.selected.length}석)`, selectedSeats().map(s => `${grade(s).label} ${seatLabel(s)}`).join('<br>') || '<span class="gray">선택한 좌석이 없습니다.</span>', 'sidebar-seats'],
    ['티켓금액', money(t.ticket)],
    (hasStep('price') || hasStep('option')) && ['할인금액', `−${money(t.discount)}`],
    ['수령방법', deliveryLabel()],
    hasStep('delivery') && ['배송료', money(t.shipping)],
  ].filter(Boolean);
  return `<aside class="booking-sidebar"><div class="summary-show"><div class="mini-poster">${event().poster[1]}</div><div><strong>${event().short}</strong><p>${place().name}<br>${event().period}</p></div></div><h3>${provider().summaryTitle}</h3><dl class="summary-info">${rows.map(([dt, dd, id]) => `<div><dt>${dt}</dt><dd${id ? ` id="${id}"` : ''}>${dd}</dd></div>`).join('')}</dl><div class="summary-total"><span>총 결제금액</span><strong>${money(total())}</strong></div><div class="hold-info">${state.holdStarted !== null ? '좌석 유지 <strong data-hold>3:00</strong><small>연습용 제한시간</small>' : '좌석도·금액은 가상 예시입니다.'}</div><div class="window-actions"><button id="previous-step" ${state.step === 0 || state.phase !== 'booking' ? 'disabled' : ''}>이전단계</button><button id="next-step" class="next-button" ${nextDisabled() ? 'disabled' : ''}>${nextLabel()} <span>›</span></button></div></aside>`;
}
function renderWindow() {
  const dialog = $('booking-dialog');
  if (!dialog.open) return;
  Object.assign(dialog.dataset, { layout: provider().layout, pane: provider().pane, skin: skin(), venue: event().venue });
  $('window-title').textContent = windowTitle();
  const focus = document.activeElement?.dataset.seat;
  const content = $('window-content');
  if (state.phase === 'queue') {
    content.innerHTML = `<section class="queue-screen"><span class="queue-symbol">⌛</span><h2>예매 대기 중입니다.</h2><p>접속 순서에 따라 예매창으로 자동 이동합니다.</p><div class="queue-number"><span>나의 대기순서</span><strong>${state.queue.toLocaleString()}</strong></div><progress max="824" value="${824 - state.queue}" aria-label="연습 대기열 진행"></progress><p class="gray">연습용 대기열 · 실제 대기시간과 무관합니다.</p><button id="cancel-queue" class="plain-button">연습 중단</button></section>`; return;
  }
  content.innerHTML = `<ol class="booking-steps" style="--steps:${provider().steps.length}">${provider().steps.map((step, i) => `<li class="${i === state.step ? 'current' : i < state.step ? 'complete' : ''}" ${i === state.step ? 'aria-current="step"' : ''}><small>STEP ${i + 1}</small><strong>${step}</strong></li>`).join('')}</ol><div class="booking-body"><section class="booking-main" data-step-kind="${kind()}">${stepContent()}</section>${sidebar()}</div><div class="window-status"><span>독립 연습 화면 · ${providers[skin()].name} ${provider().kind} · 가상 ${terms().place}</span><span>진행 시간 <b data-elapsed>${seconds(state.elapsed)}</b></span></div>`;
  if (state.phase === 'captcha') renderCaptcha();
  if (focus) content.querySelector(`[data-seat="${focus}"]:not(:disabled)`)?.focus({ preventScroll: true });
}
const title = hint => `<div class="panel-title"><h2>${provider().steps[state.step]}</h2><span>${hint}</span></div>`;
const buyer = () => '<h3>예매자 확인</h3><dl class="fake-buyer"><div><dt>이름</dt><dd>연습 관객</dd></div><div><dt>연락처</dt><dd>010-0000-0000 (가상)</dd></div><div><dt>이메일</dt><dd>practice@example.com (가상)</dd></div></dl><p class="gray">가상 정보입니다. 실제 개인정보는 입력받지 않습니다.</p>';
const checkbox = (id, checked, text) => `<label class="agreement"><input id="${id}" type="checkbox" ${checked ? 'checked' : ''}> ${text}</label>`;
const summaryBox = heading => `<div class="confirmation-box"><h3>${heading}</h3><p>${currentDate().label} ${currentDate().time}</p><p>${selectedSeats().map(seatLabel).join(' / ')}</p><p>수령 방법: ${deliveryLabel()}</p><strong>가상 결제금액 ${money(total())}</strong></div>`;
const gradeDots = () => Object.values(place().grades).map(g => `<p><i class="dot ${g.tone}"></i>${g.label} <b>${money(g.price)}${provider().dynamicPricing ? '~' : ''}</b></p>`).join('');
function stepContent() {
  return { date: dateStep, seats: seatContent, option: optionStep, price: priceStep, delivery: deliveryStep, payment: paymentStep, membership: membershipStep, handoff: handoffStep, fanclub: fanclubStep, review: reviewStep }[kind()]();
}
function dateStep() {
  const e = event();
  const picker = provider().dateStyle === 'cards'
    ? `<div class="date-cards">${e.dates.map(d => `<button data-date="${d.id}" data-calendar="window" class="${state.date === d.id ? 'selected' : ''}" aria-label="${d.label}" aria-pressed="${state.date === d.id}"><small>${d.label.slice(5)}</small><b>${d.time}</b></button>`).join('')}</div>`
    : calendar(state.date, 'window', e);
  const where = ['desktop', 'partner'].includes(provider().layout) ? '오른쪽 아래' : '아래';
  const remaining = Object.entries(place().grades).map(([id, g]) => `<p><i class="dot ${g.tone}"></i> ${g.label} <b>${available().filter(s => s.grade === id).length}석</b></p>`).join('');
  return `${title(`${terms().schedule}을 확인하세요.`)}<div class="date-step"><section><h3>${terms().day} 선택</h3>${picker}</section><section><h3>${terms().session} 선택</h3><button class="session-row selected" id="window-session">${sessionText()} <span>선택</span></button><div class="remaining-table"><h4>좌석등급 / 잔여석</h4>${remaining}</div></section></div><div class="step-notice">날짜를 선택한 후 ${where} <b>${provider().nextAction}</b>을 눌러주세요.</div>`;
}
function priceStep() {
  const label = terms().price;
  return `${title('선택한 좌석의 가격을 확인하세요.')}<div class="form-section"><h3>가격 / 할인 선택</h3><table class="price-table"><thead><tr><th>좌석</th><th>등급</th><th>가격</th></tr></thead><tbody>${selectedSeats().map(s => `<tr><td>${seatLabel(s)}</td><td>${grade(s).label}</td><td>${money(price(s))}</td></tr>`).join('')}</tbody></table><label class="form-row">${label[0]}<select id="discount"><option value="0" ${state.discount === 0 ? 'selected' : ''}>${label[1]}</option><option value="0.1" ${state.discount === .1 ? 'selected' : ''}>${label[2]}</option></select></label>${provider().coupons ? '<div class="coupon-box"><h3>쿠폰 선택</h3><p>사용 가능한 연습 쿠폰이 없습니다.</p></div>' : '<p class="gray">할인 자격 및 금액은 연습용 예시입니다.</p>'}${provider().dynamicPricing ? '<p class="gray">좌석 선택 완료 시점의 가격으로 고정되었습니다. (연습용 다이나믹 프라이싱)</p>' : ''}<div class="price-sum">티켓 금액 합계 <strong>${money(totals().ticket - totals().discount)}</strong></div></div>`;
}
function deliveryStep() {
  return `${title('수령 방법과 예매자 정보를 확인하세요.')}<div class="form-section"><h3>티켓 수령 방법</h3><div class="radio-options"><label><input type="radio" name="delivery" value="venue" ${state.delivery === 'venue' ? 'checked' : ''}> 현장수령</label><label><input type="radio" name="delivery" value="post" ${state.delivery === 'post' ? 'checked' : ''}> 배송 · 3,500원</label></div><div class="delivery-details">${state.delivery === 'venue' ? '공연 당일 현장 티켓박스에서 수령하는 연습입니다.' : '<b>가상 배송지</b><p>서울특별시 연습구 첫열로 101 · 연습용 주소</p><span class="gray">실제 주소 입력 없이 배송 선택 순서만 연습합니다.</span>'}</div>${buyer()}</div>`;
}
function paymentStep() {
  if (provider().free) return `${title('신청 내용을 확인하고 확정하세요.')}<div class="form-section"><div class="payment-banner">연습용 신청 확정 · 비용 없음</div>${summaryBox('최종 신청 확인')}${checkbox('payment-agreement', state.agreed, '위 신청 내용을 확인했으며, 연습용 신청을 확정합니다.')}</div>`;
  const [field, account] = paymentAccount(state.payment);
  return `${title('마지막 단계까지 침착하게 확인하세요.')}<div class="form-section"><div class="payment-banner">연습용 가상 결제 · 실제 청구 금액 0원</div><h3>결제수단 선택</h3><div class="payment-options">${paymentMethods(provider()).map(([id, name]) => `<label class="${state.payment === id ? 'selected' : ''}"><input type="radio" name="payment" value="${id}" ${state.payment === id ? 'checked' : ''}>${name}</label>`).join('')}</div><label class="form-row">${field}<select id="fake-payment"><option>${account}</option></select></label><p class="gray">카드번호·계좌번호·간편결제 비밀번호를 입력하지 않는 연습입니다.</p>${summaryBox('최종 예매 확인')}${checkbox('payment-agreement', state.agreed, '위 예매 정보를 확인했으며, 연습용 가상 결제에 동의합니다.')}</div>`;
}
function membershipStep() {
  return `${title('이용 조건을 확인한 뒤 일정 선택으로 이동하세요.')}<div class="form-section"><div class="payment-banner">연습용 이용 확인 · 실제 로그인·멤버십 확인 없음</div><dl class="fake-buyer"><div><dt>계정</dt><dd>연습 관객 (가상 계정)</dd></div><div><dt>이용 상태</dt><dd>연습용 확인 완료</dd></div><div><dt>티켓 형태</dt><dd>${deliveryLabel()}</dd></div></dl><p class="gray">실제 예매 가능 조건은 해당 공연 공지를 확인하세요.</p>${checkbox('access-confirm', state.accessConfirmed, '연습용 이용 조건을 확인했습니다.')}</div>`;
}
function handoffStep() {
  const partner = providers[provider().partner];
  return `${title('제휴 예매처로 넘어가는 흐름을 확인하세요.')}<div class="form-section"><div class="handoff-flow"><span>${provider().brand}</span><i>→</i><span>${partner.brand}</span></div><p>이 공연의 좌석 예매는 제휴 예매처에서 진행되는 상황을 연습합니다. 다음 단계부터 로컬 ${partner.name}형 연습창으로 바뀝니다.</p><p class="gray">실제 사이트로 이동하거나 계정을 연동하지 않습니다.</p>${checkbox('access-confirm', state.accessConfirmed, '제휴 예매창으로 전환되는 것을 확인했습니다.')}</div>`;
}
function fanclubStep() {
  const g = provider().gate || {}, label = g.label || '멤버십 번호';
  const rows = g.rows || [['사전 신청', '완료 (가상)'], ['선예매 매수', `${event().unit}당 1인 1매`], ['관람 조건', '멤버십 이름·예매자·관람자 일치 (연습 안내)']];
  const verify = state.accessConfirmed
    ? `<p class="verified">${g.verified || '✓ 선예매 인증이 완료되었습니다. 예매창으로 입장하세요.'}</p>`
    : `<form id="member-form" class="verify-row"><input id="member-code" maxlength="8" autocomplete="off" spellcheck="false" placeholder="${label} 8자리" aria-label="${label}" aria-describedby="member-error"><button type="submit">인증하기</button></form><p id="member-error" class="captcha-error" role="alert">${state.memberError}</p>`;
  return `${title(g.title || '사전 신청 내역을 확인하고 멤버십 번호로 인증하세요.')}<div class="form-section"><div class="member-card"><small>${g.card || 'FAN MEMBERSHIP · 연습용'}</small><b>연습 관객</b><span>${label} <strong>${state.memberCode}</strong></span></div><dl class="fake-buyer">${rows.map(([dt, dd]) => `<div><dt>${dt}</dt><dd>${dd}</dd></div>`).join('')}</dl>${verify}<p class="gray">${g.note || '실제 팬 플랫폼 계정·멤버십을 확인하지 않습니다.'}</p></div>`;
}
function reviewStep() {
  return `${title('예매 정보를 확인하세요.')}<div class="form-section">${summaryBox('예매 내용')}${buyer()}${checkbox('review-confirm', state.reviewConfirmed, '위 예매 정보를 확인했습니다.')}</div>`;
}
function optionStep() {
  const p = provider(), stock = p.stockWord || '석';
  const cards = p.options.map(o => {
    const left = optionLeft(o), base = place().grades[section(o.sections[0]).grade].price, chosen = state.option === o.id;
    const priceTag = p.free ? '<strong>신청</strong>' : `${o.discount ? `<s>${money(base)}</s><em>${Math.round(o.discount * 100)}%</em>` : ''}<strong>${money(Math.floor(base * (1 - o.discount)))}</strong>`;
    const stockTag = p.lottery ? (left ? `잔여 약 ${left}${stock}` : '접수 마감') : left ? `잔여 ${left}${stock}` : '마감';
    return `<label class="option-card ${chosen ? 'selected' : ''} ${left ? '' : 'sold-out'}"><input type="radio" name="option" value="${o.id}" ${chosen ? 'checked' : ''} ${left && state.phase === 'booking' ? '' : 'disabled'}><span class="option-name"><b>${o.label}</b><small>${o.note}</small></span><span class="option-price">${priceTag}</span><span class="option-stock">${stockTag}</span></label>`;
  }).join('');
  const hint = p.optionTitle || '할인 상품을 고르면 좌석이 자동 배정됩니다.';
  const notice = p.optionTitle ? `${terms().option} 선택 후 ${p.seatAction}를 누르세요.` : `상품을 선택하고 ${p.seatAction}를 누르면 ${state.quantity}매가 자동 배정됩니다.`;
  return `${title(hint)}<div class="form-section"><div class="option-list">${cards}</div><div class="step-notice" id="seat-message" role="status">${state.message || notice}</div></div>`;
}
const available = () => state.seats.filter(s => !s.excluded && !state.taken.has(s.id));
function seatContent() {
  const current = section(state.section) || (place().sections.length === 1 ? place().sections[0] : null);
  const single = place().sections.length === 1;
  const hint = `${single ? '' : '구역을 선택하고 '}좌석 ${state.quantity}개를 클릭한 뒤, ${provider().seatAction}를 눌러주세요.${provider().mixed ? ' 등급이 달라도 한 번에 결제할 수 있습니다 (혼합 예매).' : ''}`;
  return `<div class="panel-title"><h2>${provider().steps[state.step]}</h2><div><span>${current ? current.name || `${current.id}구역` : '전체 좌석 배치도'}</span><button id="refresh-seats">좌석 새로고침 ↻</button></div></div><div class="seat-layout"><div class="seat-map-area">${current ? detailMap(current) : overviewMap()}<div class="map-caption"><span>${place().name} ${place().fictional ? '(가상)' : '(연습용 단순화 배치)'} · ${state.quantity}매${state.adjacent ? ' · 연석 연습' : ''}</span><span>선택 ${state.selected.length} / ${state.quantity}</span></div></div><aside class="seat-controls"><h3>좌석등급 / 잔여석</h3><div class="seat-grades">${gradeDots()}</div><h3>구역 선택</h3><div class="section-list">${place().sections.map(s => { const left = available().filter(a => a.section === s.id); const now = provider().dynamicPricing && left.length ? ` · ${money(livePrice(left[0]))}` : ''; return `<button data-zone="${s.id}" class="${s.id === state.section ? 'selected' : ''}">${s.name || `${s.id}구역`} <span>${left.length}석${now}</span></button>`; }).join('')}</div>${single ? '' : '<button id="all-sections" class="map-reset">전체 배치도 보기</button>'}<div class="seat-key"><span><i class="selected-dot"></i> 선택좌석</span><span><i class="taken-dot"></i> 선택불가</span></div></aside></div><div class="step-notice" id="seat-message" role="status">${state.message || hint}</div>`;
}
function overviewMap() {
  const v = place(), left = id => available().filter(a => a.section === id).length;
  const decor = v.decor.map(d => {
    const label = d.label && (d.labelAt || shapeCenter(d)), text = d.text ? `<text class="vz-note" x="${d.at[0]}" y="${d.at[1]}">${d.text}</text>` : '';
    return text || `<path class="vz-${d.cls}" d="${shapePath(d)}"/>${label ? `<text class="vz-${d.cls}-text" x="${label[0]}" y="${label[1]}">${d.label}</text>` : ''}`;
  }).join('');
  const zones = v.sections.map(s => {
    const n = left(s.id), [x, y] = shapeCenter(s.shape), name = sectionName(s);
    return `<g class="zone ${grade(s).tone}${n ? '' : ' soldout'}" data-zone="${s.id}" tabindex="0" role="button" aria-label="${name} ${grade(s).label} ${n}석"><title>${name} · ${grade(s).label} · ${n}석</title><path d="${shapePath(s.shape)}"/><text x="${x}" y="${y}">${s.tag || s.id}</text></g>`;
  }).join('');
  return `<div class="venue-overview ${v.type}"><svg viewBox="0 0 400 300" role="group" aria-label="${v.name} 전체 좌석 배치도">${decor}${zones}</svg><span class="venue-name">${v.label}</span></div>`;
}
function detailMap(current) {
  // Aisles become empty grid columns; rows/seats use the venue's own naming when it has one.
  const aisles = current.aisles || [], rowLabel = place().rowLabel || (row => `${row}열`);
  const rows = Array.from({ length: current.rows }, (_, row) => `<span class="row-label">${rowLabel(row + 1)}</span>${state.seats.filter(s => s.section === current.id && s.row === row + 1).map(s => {
    const unavailable = s.excluded || state.taken.has(s.id);
    return `<button class="seat ${grade(s).tone} ${state.selected.includes(s.id) ? 'chosen' : ''}" data-seat="${s.id}" aria-label="${seatLabel(s)}${unavailable ? ' 선택불가' : ''}" title="${seatLabel(s)}" aria-pressed="${state.selected.includes(s.id)}" ${unavailable || state.phase !== 'booking' ? 'disabled' : ''}></button>${aisles.includes(s.number) ? '<span class="aisle" aria-hidden="true"></span>' : ''}`;
  }).join('')}`).join('');
  return `<div class="detail-map"><div class="detail-stage">${place().stage}</div><div class="seat-grid" style="--columns:${current.columns + aisles.length}">${rows}</div><p class="seat-direction">${place().seatHint || '왼쪽 ← 좌석 번호 → 오른쪽'}</p></div>`;
}
function newCaptcha() { state.captcha = Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join(''); }
function renderCaptcha() {
  const overlay = document.createElement('section'); overlay.className = 'captcha-overlay'; overlay.setAttribute('role', 'region'); overlay.setAttribute('aria-labelledby', 'captcha-title');
  overlay.innerHTML = `<form id="captcha-form" class="captcha-box"><h2 id="captcha-title">보안문자 입력</h2><p>아래 문자를 입력해주세요. 대소문자는 구분하지 않습니다.</p><div class="captcha-art" aria-hidden="true">${[...state.captcha].map((c, i) => `<span style="transform:rotate(${[-12, 9, -7, 13, -9, 5][i]}deg)">${c}</span>`).join('')}</div><label class="sr-only" for="captcha-input">연습용 보안문자 ${state.captcha}</label><div class="captcha-input-row"><input id="captcha-input" maxlength="6" autocomplete="off" spellcheck="false" placeholder="영문 6자리" aria-describedby="captcha-error"><button type="button" id="refresh-captcha" aria-label="보안문자 새로고침">↻</button></div><p id="captcha-error" class="captcha-error" role="alert">${state.captchaError}</p><button type="submit" class="next-button">입력완료</button><small>연습용 보안문자 · 실제 인증이 아닙니다.</small></form>`;
  $('window-content').append(overlay); $('captcha-input').focus();
}
function enterSeats() {
  state.message = ''; state.discount = 0; state.agreed = false; state.reviewConfirmed = false; state.holdStarted = null;
  if ($('use-captcha').checked && !state.captchaPassed) { state.phase = 'captcha'; newCaptcha(); state.captchaError = ''; renderWindow(); }
  else { state.phase = 'booking'; renderWindow(); startCompetition(); }
}
function startCompetition() {
  clearInterval(competitors);
  competitors = setInterval(() => {
    if (!seatPhase() || !['booking', 'checking'].includes(state.phase)) return;
    compete(state.seats, state.taken, config().batch);
    if (state.phase === 'booking' && state.selected.some(id => state.taken.has(id))) { state.failures++; state.selected = state.selected.filter(id => !state.taken.has(id)); state.message = '선택한 좌석이 선점되었습니다. 다른 좌석을 선택해주세요.'; }
    if (!hasAvailability(state.seats, state.taken, state.quantity, state.adjacent)) finish(false);
    else renderWindow();
  }, config().interval);
}
async function confirmSeats() {
  if (state.phase !== 'booking') return;
  const option = kind() === 'option' ? currentOption() : null;
  if (kind() === 'option') {
    if (!option) return;
    state.selected = provider().ordered && !state.adjacent
      ? available().filter(s => option.sections.includes(s.section)).sort((a, b) => a.number - b.number).slice(0, state.quantity).map(s => s.id)
      : autoAssign(state.seats, state.taken, state.quantity, state.adjacent, option.sections);
    if (state.selected.length < state.quantity) state.selected = [];
    if (!state.selected.length) { state.message = provider().failMessage || '선택한 상품이 매진되었습니다. 다른 상품을 선택해주세요.'; renderWindow(); return; }
  }
  if (!selectionValid()) return;
  state.phase = 'checking'; const run = state.run; renderWindow();
  await new Promise(resolve => setTimeout(resolve, config().latency));
  if (run !== state.run || state.phase !== 'checking') return;
  if (!selectionValid() || Math.random() < config().failure * (option?.odds ?? 1)) {
    const message = option ? provider().failMessage || '다른 예매자가 먼저 구매했습니다. 다시 시도해주세요.' : '이미 선택된 좌석입니다. 다른 좌석을 선택해주세요.';
    state.selected.forEach(id => state.taken.add(id)); state.selected = []; state.failures++; state.phase = 'booking'; state.message = message;
    renderWindow(); window.alert(message);
    if (!hasAvailability(state.seats, state.taken, state.quantity, state.adjacent)) finish(false);
  } else {
    clearInterval(competitors);
    selectedSeats().forEach(seat => { state.locked[seat.id] = livePrice(seat); });
    if (option) state.discount = option.discount;
    state.seatTime = performance.now() - state.started; state.holdStarted = performance.now(); state.phase = 'booking'; state.step = seatStep(provider()) + 1; state.message = ''; renderWindow();
  }
}
function next() {
  if (nextDisabled()) return;
  if (seatPhase()) return confirmSeats();
  if (kind() === 'payment') return finish(true);
  state.step++;
  if (seatPhase()) { state.captchaPassed = false; resetSeats(); enterSeats(); }
  else renderWindow();
}
function previous() {
  if (state.phase !== 'booking' || !state.step) return;
  const seats = seatStep(provider());
  if (state.step === seats) { clearInterval(competitors); state.selected = []; state.section = null; state.message = ''; }
  else if (state.step === seats + 1) releaseHold();
  state.step--; state.agreed = false; state.reviewConfirmed = false;
  if (state.step === seats) startCompetition();
  renderWindow();
}
function finish(success) {
  clearTimers(); const elapsed = performance.now() - state.started;
  const record = { id: crypto.randomUUID(), date: new Date().toISOString(), elapsed, seatTime: state.seatTime, seats: selectedSeats().map(seatLabel).join(' / ') || '좌석 소진', provider: state.provider, performance: state.date, difficulty: state.difficulty, failures: state.failures, firstClick: state.firstClick, success, amount: success ? total() : 0, reaction: state.reaction, early: state.early };
  const bestKey = `${state.provider}:${state.difficulty}`, prev = best[bestKey], scored = success && Number.isFinite(record.seatTime);
  const isBest = scored && (!prev || record.seatTime < prev.seatTime);
  if (isBest) { best[bestKey] = { seatTime: record.seatTime, elapsed, date: record.date }; try { localStorage.setItem(BEST_KEY, JSON.stringify(best)); } catch { /* storage blocked: keep in memory */ } }
  state.openAt = null; state.earlyClicks = 0;
  history.unshift(record); history = history.slice(0, 30); const saved = saveHistory();
  if (user) sync.push(record).then(() => syncStatus('기록이 계정에 저장되었습니다.'), syncFailed);
  $('booking-dialog').close(); state.phase = 'idle'; state.holdStarted = null; setSettingsLocked(false); $('book-button').textContent = bookLabel();
  $('result-title').textContent = success ? '예매 흐름을 끝까지 완주했어요!' : '좌석이 모두 소진됐어요';
  $('result-description').textContent = `${provider().name} · ${record.seats}`;
  const badge = $('result-badge'); badge.hidden = !scored; badge.className = `result-badge${isBest ? ' best' : ''}`;
  if (scored) badge.textContent = isBest ? (prev ? `개인 최고 기록! ${seconds(prev.seatTime)} → ${seconds(record.seatTime)}` : `${difficulties[state.difficulty].label} 첫 기록이에요`) : `개인 최고 ${seconds(prev.seatTime)}보다 ${seconds(record.seatTime - prev.seatTime)} 느렸어요`;
  $('result-reaction-box').hidden = record.reaction === null || record.reaction === undefined;
  if (!$('result-reaction-box').hidden) $('result-reaction').textContent = `${(record.reaction / 1000).toFixed(2)}초${record.early ? ` · 일찍 ${record.early}번` : ''}`;
  $('result-seat-time').textContent = seconds(record.seatTime); $('result-time').textContent = seconds(elapsed); $('result-failures').textContent = `${state.failures}회`;
  $('result-tip').textContent = (success ? '실제 청구 금액은 0원입니다. 다음 연습에서는 좌석 확보 시간을 줄여보세요.' : '다른 구역으로 빠르게 이동하며 다시 도전해보세요.') + (saved ? '' : ' 브라우저 저장이 차단되어 기록은 이 창에서만 유지됩니다.');
  renderHistory(); $('result-dialog').showModal();
}
function renderStats() {
  const box = $('history-stats'); if (!history.length) { box.replaceChildren(); return; }
  const avg = list => list.reduce((a, b) => a + b, 0) / list.length, ok = history.filter(r => r.success);
  const seatTimes = ok.map(r => r.seatTime).filter(Number.isFinite), reacts = history.map(r => r.reaction).filter(Number.isFinite);
  const cards = [['연습', `${history.length}회`], ['성공률', `${Math.round(ok.length / history.length * 100)}%`], ['최고 좌석 확보', seatTimes.length ? seconds(Math.min(...seatTimes)) : '—'], ['평균 완료', ok.length ? seconds(avg(ok.map(r => r.elapsed))) : '—']];
  if (reacts.length) cards.push(['평균 오픈 반응', `${(avg(reacts) / 1000).toFixed(2)}초`]);
  const groups = {}; history.forEach(r => { if (providers[r.provider]) (groups[r.provider] ||= []).push(r); });
  const rows = Object.entries(groups).map(([id, list]) => {
    const good = list.filter(r => r.success), bests = Object.entries(best).filter(([k]) => k.startsWith(id + ':')).map(([, v]) => v.seatTime);
    return `<tr><th>${providers[id].name}</th><td>${list.length}회</td><td>${Math.round(good.length / list.length * 100)}%</td><td>${bests.length ? seconds(Math.min(...bests)) : '—'}</td><td>${good.length ? seconds(avg(good.map(r => r.elapsed))) : '—'}</td></tr>`;
  }).join('');
  box.innerHTML = `<div class="stat-cards">${cards.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div><table class="stat-table"><thead><tr><th>예매처</th><td>연습</td><td>성공률</td><td>최고 좌석 확보</td><td>평균 완료</td></tr></thead><tbody>${rows}</tbody></table>`;
}
function renderHistory() {
  renderStats(); renderRecent();
  $('history-count').textContent = history.length; $('history-list').replaceChildren();
  if (!history.length) { $('history-list').innerHTML = '<div class="history-empty"><h3>아직 연습 기록이 없어요.</h3><p>예매 흐름을 끝까지 완료하면 기록이 남습니다.</p></div>'; return; }
  history.forEach(record => {
    const row = document.createElement('article'); row.className = 'history-row';
    [record.success ? '완료' : '종료', providers[record.provider]?.name || '기본 연습', new Date(record.date).toLocaleString('ko-KR'), record.seats, `좌석 ${seconds(record.seatTime ?? null)} / 전체 ${seconds(record.elapsed)}`, `${difficulties[record.difficulty].label} · 실패 ${record.failures ?? 0}회`].forEach(text => { const span = document.createElement('span'); span.textContent = text; row.append(span); }); $('history-list').append(row);
  });
}
document.addEventListener('click', ev => {
  const target = ev.target.closest('button, [data-zone]'); if (!target || target.disabled) return;
  if (target.dataset.category && state.phase === 'idle') {
    state.category = target.dataset.category; state.picked = providers[state.provider].category === state.category;
    renderTabs(); renderProduct(); window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (target.dataset.jump && state.phase === 'idle') {
    const id = target.dataset.jump; state.provider = id; state.category = providers[id].category; state.picked = true; $('provider-search').value = '';
    renderTabs(); renderProduct(); applyCaptchaDefault(); $('provider-stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (target.id === 'menu-back' && state.phase === 'idle') { state.category = null; renderTabs(); renderProduct(); }
  if (target.dataset.provider && state.phase === 'idle') {
    const first = !state.picked; state.provider = target.dataset.provider; state.picked = true; renderTabs(); renderProduct(); applyCaptchaDefault();
    if (first) $('provider-stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (target.dataset.view) { const practice = target.dataset.view === 'practice'; $('practice-view').hidden = !practice; $('history-view').hidden = practice; document.querySelectorAll('[data-view]').forEach(el => el.classList.toggle('active', el.dataset.view === target.dataset.view)); }
  if (target.dataset.date && (state.phase === 'idle' || kind() === 'date' && state.phase === 'booking')) changeDate(target.dataset.date);
  if (target.dataset.zone && kind() === 'seats' && state.phase === 'booking') { state.section = target.dataset.zone; renderWindow(); }
  if (target.dataset.seat && state.phase === 'booking' && kind() === 'seats' && !state.taken.has(target.dataset.seat)) {
    const id = target.dataset.seat;
    if (state.firstClick === null) state.firstClick = performance.now() - state.started;
    if (state.selected.includes(id)) state.selected = state.selected.filter(s => s !== id);
    else if (state.selected.length < state.quantity) state.selected.push(id);
    else { state.message = `최대 ${state.quantity}매까지 선택할 수 있습니다. 기존 좌석을 해제해주세요.`; renderWindow(); return; }
    state.message = state.adjacent && state.selected.length === state.quantity && !selectionValid() ? '연석 연습에서는 같은 구역·같은 열의 붙어 있는 좌석을 선택해주세요.' : ''; renderWindow();
  }
  const actions = { 'book-button': start, 'close-booking': cancel, 'cancel-queue': cancel, 'next-step': next, 'previous-step': previous, 'all-sections': () => { if (state.phase === 'booking') { state.section = null; renderWindow(); } }, 'refresh-seats': () => { if (state.phase === 'booking') { state.selected = state.selected.filter(id => !state.taken.has(id)); state.message = '현재 잔여좌석으로 갱신했습니다.'; renderWindow(); } }, 'refresh-captcha': () => { newCaptcha(); state.captchaError = ''; renderWindow(); }, 'close-result': () => $('result-dialog').close(), retry: () => { $('result-dialog').close(); start(); }, 'clear-history': () => { if (!history.length || !window.confirm('연습 기록을 모두 지울까요?')) return; best = {}; try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(BEST_KEY); } catch { window.alert('저장소 접근이 제한되어 기록을 지우지 못했습니다.'); return; } history = []; renderHistory(); if (user) sync.clear().then(() => syncStatus('계정의 기록도 지웠습니다.'), syncFailed); } };
  actions[target.id]?.();
});
document.addEventListener('input', ev => { if (ev.target.id === 'provider-search') renderSearch(); });
document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && ev.target.id === 'provider-search') { ev.target.value = ''; renderSearch(); } });
document.addEventListener('change', ev => {
  const el = ev.target;
  if (el.id === 'venue' && state.phase === 'idle') { state.venueChoice[venueKey()] = el.value; state.section = null; renderProduct(); }
  if (el.name === 'difficulty' && state.phase === 'idle') applyCaptchaDefault();
  if (el.id === 'open-clock') { state.openAt = null; $('book-button').classList.remove('not-open'); $('book-button').textContent = bookLabel(); renderProduct(); tickClock(); }
  if (el.id === 'discount') { state.discount = Number(el.value); renderWindow(); }
  if (el.name === 'delivery') { state.delivery = el.value; renderWindow(); }
  if (el.name === 'payment') { state.payment = el.value; state.agreed = false; renderWindow(); }
  if (el.name === 'option') { state.option = el.value; state.message = ''; if (state.firstClick === null) state.firstClick = performance.now() - state.started; renderWindow(); }
  const flag = { 'payment-agreement': 'agreed', 'access-confirm': 'accessConfirmed', 'review-confirm': 'reviewConfirmed' }[el.id];
  if (flag) { state[flag] = el.checked; $('next-step').disabled = nextDisabled(); }
});
document.addEventListener('submit', ev => {
  const form = ev.target.id;
  if (form === 'member-form') {
    ev.preventDefault();
    if ($('member-code').value.trim().toUpperCase() === state.memberCode) { state.accessConfirmed = true; state.memberError = ''; }
    else state.memberError = '멤버십 번호가 일치하지 않습니다. 다시 입력해주세요.';
    renderWindow(); if (!state.accessConfirmed) $('member-code').focus();
    return;
  }
  if (form !== 'captcha-form') return; ev.preventDefault();
  if ($('captcha-input').value.trim().toUpperCase() !== state.captcha) { state.captchaError = '문자가 일치하지 않습니다. 다시 입력해주세요.'; renderWindow(); }
  else { state.captchaPassed = true; state.phase = 'booking'; renderWindow(); startCompetition(); }
});
// SVG zones are not buttons, so Enter/Space must be forwarded as a click.
document.addEventListener('keydown', ev => {
  const zone = ev.target.closest?.('g[data-zone]');
  if (zone && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); zone.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
});
$('booking-dialog').addEventListener('cancel', ev => { ev.preventDefault(); cancel(); });
window.addEventListener('pagehide', clearTimers);
// Account sync is optional: without /config.js values the app stays fully local.
async function onUser(next) {
  user = next;
  $('account-button').textContent = user ? '로그아웃' : '로그인';
  $('account-email').textContent = user?.email || '';
  if (!user) { syncStatus('로그인하면 기록이 계정에 저장되어 다른 기기에서도 볼 수 있습니다.'); return; }
  syncStatus('계정 기록과 동기화하는 중…');
  try { history = await sync.merge(history); saveHistory(); renderHistory(); syncStatus(`${user.email} 계정과 동기화되었습니다.`); } catch { syncFailed(); }
}
async function initSync() {
  try {
    const { supabaseConfig } = await import('./config.js');
    if (!supabaseConfig) return;
    sync = (await import('./lib/sync.js')).createSync(supabaseConfig);
    $('account-button').hidden = false; sync.onAuth(onUser);
  } catch { sync = null; }
}
$('account-button').addEventListener('click', () => {
  if (user) { sync.signOut().catch(syncFailed); return; }
  $('login-message').textContent = ''; $('login-dialog').showModal(); $('login-email').focus();
});
$('login-form').addEventListener('submit', async ev => {
  ev.preventDefault(); if (ev.submitter?.value === 'cancel') { $('login-dialog').close(); return; }
  const email = $('login-email').value.trim(); $('login-message').textContent = '로그인 링크를 보내는 중…';
  try { await sync.signIn(email); $('login-message').textContent = `${email}로 로그인 링크를 보냈습니다. 메일의 링크를 열면 로그인됩니다.`; }
  catch (error) { $('login-message').textContent = `링크를 보내지 못했습니다. ${error.message || ''}`.trim(); }
});
renderModes(); renderTabs(); renderProduct(); applyCaptchaDefault(); renderHistory(); initSync();
