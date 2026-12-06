const byId = id => document.getElementById(id);
const status = byId('status');
const results = byId('results');
const history = byId('history');
let response;
let revision = 0;
let cards = [];
let currentSearch;
let stationCatalog;

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* Browsing with storage disabled still supports searching. */ }
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function applySettings({radius, modes}) {
  byId('radius').value = radius;
  byId('rail').checked = modes.includes('rail');
  byId('bus').checked = modes.includes('bus');
}
function settings() {
  return {
    radius: Number(byId('radius').value),
    modes: ['rail', 'bus'].filter(mode => byId(mode).checked),
  };
}
function time(timestamp, zone, date = false) {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: zone, ...(date ? {month: 'numeric', day: 'numeric'} : {}),
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(timestamp * 1000);
}
function secondsText(seconds) {
  return Math.floor(seconds / 60) + '分 ' + String(seconds % 60).padStart(2, '0') + '秒';
}
function shownTime(timestamp, zone, now) {
  const day = new Intl.DateTimeFormat('ja-JP', {timeZone: zone, day: 'numeric', month: 'numeric'});
  return time(timestamp, zone, day.format(timestamp * 1000) !== day.format(now * 1000));
}
function mapLink(label, point, directions = false) {
  const action = directions ? 'dir' : 'search';
  const params = new URLSearchParams({api: '1'});
  const coordinates = point.lat + ',' + point.lon;
  if (directions) {
    const search = currentSearch;
    if (search?.fromHistory) params.set('origin', search.lat + ',' + search.lon);
    params.set('destination', coordinates);
    params.set('travelmode', 'walking');
    params.set('dir_action', 'navigate');
  } else {
    params.set('query', coordinates);
  }
  const link = node('a', label);
  link.href = 'https://www.google.com/maps/' + action + '/?' + params;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}
function renderTrip(card, current, next, now, vehicle) {
  const {group, count, meta, links, route} = card;
  const {zone} = group;
  route.textContent = group.route + ' ・ ' + (current ? current.destination : '以降の便なし');
  if (!current) {
    count.replaceChildren(node('small', '取得した時刻表の範囲'), node('strong', '発車予定なし'));
    meta.replaceChildren();
    links.replaceChildren(...(card.last ? [mapLink('地図のピン', card.last), mapLink('徒歩ナビ', card.last, true)] : []));
    return;
  }
  card.last = current;
  count.replaceChildren(node('small', '発車まで'), node('strong'));
  meta.replaceChildren(
    node('div', shownTime(current.departure, zone, now) + ' 発 ・ ' + current.destination),
    node('div', next ? '次便 ' + shownTime(next.departure, zone, now) + ' 発 ・ ' + next.destination : '次便の掲載なし')
  );
  if (current.arrival != null) {
    card.arrival = node('div');
    meta.append(card.arrival);
  } else {
    card.arrival = null;
  }
  links.replaceChildren(mapLink('地図のピン', current), mapLink('徒歩ナビ', current, true));
  if (vehicle) {
    links.append(mapLink('車両位置 ' + time(vehicle.timestamp, zone), vehicle));
  }
}
function tick() {
  const now = Date.now() / 1000;
  for (const card of cards) {
    if (!card.article.closest('details').open) continue;
    const index = card.group.departures.findIndex(trip => trip.departure >= Math.floor(now));
    const current = card.group.departures[index];
    const vehicle = current?.vehicle && now - current.vehicle.timestamp <= 180 ? current.vehicle : null;
    const signature = index + '/' + Boolean(vehicle);
    if (signature !== card.signature) {
      card.signature = signature;
      renderTrip(card, current, card.group.departures[index + 1], now, vehicle);
    }
    if (!current) continue;
    card.count.lastElementChild.textContent = secondsText(Math.max(0, Math.ceil(current.departure - now)));
    if (card.arrival) {
      const wait = Math.ceil(current.arrival - now);
      card.arrival.textContent = '予定到着 ' + shownTime(current.arrival, card.group.zone, now) +
        (wait >= 0 ? ' ・ あと ' + secondsText(wait) : '');
    }
  }
}
function loadStations() {
  if (stationCatalog) return stationCatalog;
  stationCatalog = fetch('/rail-stations-2022.json')
    .then(result => {
      if (!result.ok) throw new Error('駅位置データを取得できませんでした');
      return result.json();
    }).catch(error => {
      stationCatalog = null;
      throw error;
    });
  return stationCatalog;
}
async function nearbyRailStations(location) {
  if (!location.modes.includes('rail')) return [];
  const radians = degrees => degrees * Math.PI / 180;
  const latitude = radians(location.lat);
  const nearest = new Map();
  for (const [name, route, operator, lat, lon] of await loadStations()) {
    const haversine = Math.sin(radians(lat - location.lat) / 2) ** 2 +
      Math.cos(latitude) * Math.cos(radians(lat)) * Math.sin(radians(lon - location.lon) / 2) ** 2;
    const distance = 12742000 * Math.asin(Math.min(1, Math.sqrt(haversine)));
    if (distance > location.radius) continue;
    const id = JSON.stringify([name, route, operator]);
    if (!nearest.has(id) || nearest.get(id).distance > distance) {
      nearest.set(id, {name, route, operator, lat, lon, distance});
    }
  }
  return [...nearest.values()].sort((a, b) => a.distance - b.distance);
}
function officialTimetableLinks(station) {
  if (station.name !== '北花田' || !station.operator.includes('大阪市高速電気軌道')) return [];
  const base = 'https://kensaku.osakametro.co.jp/timetable/subway/dia/station/25916/1019/';
  return [['なかもず方面の公式時刻表', '1'], ['箕面萱野方面の公式時刻表', '2']].map(([label, direction]) => {
    const link = node('a', label);
    link.href = base + direction;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  });
}
function stationCard(station) {
  const article = node('article', '', 'card');
  const header = node('header');
  header.append(node('h3', station.name + '駅'), node('span', station.distance == null ? '電車' : '電車 ・ ' + Math.round(station.distance) + ' m', 'badge'));
  const links = node('div', '', 'links');
  links.append(mapLink('地図のピン', station), mapLink('徒歩ナビ', station, true), ...officialTimetableLinks(station));
  article.append(header, node('p', station.route + ' ・ ' + station.operator, 'route'),
    node('p', 'アプリ内の時刻表は未掲載', 'meta'), links);
  return article;
}
function show(data, offline = false, railStations = [], stationError = false) {
  response = data;
  const {groups, sources} = data;
  const stops = new Map();
  for (const group of groups) {
    const id = JSON.stringify([group.provider, group.mode, group.stop]);
    if (!stops.has(id)) stops.set(id, []);
    stops.get(id).push(group);
  }
  const timetableStations = groups.filter(group => group.mode === 'rail');
  const stationOnly = railStations.filter(station => !timetableStations.some(group =>
    group.stop.replace(/駅$/, '') === station.name &&
    (group.route.includes(station.route) || station.route.includes(group.route) ||
      (station.operator === group.provider && group.departures.some(trip =>
        Math.abs(trip.lat - station.lat) < 0.003 && Math.abs(trip.lon - station.lon) < 0.003)))
  ));
  const count = stops.size + new Set(stationOnly.map(station => station.operator + '/' + station.name)).size;
  byId('result-count').textContent = count ? count + 'か所' + (groups.length ? ' ・ ' + groups.length + '方面' : '') : '';
  const notes = offline ? ['オフライン表示 · この検索条件で保存した時刻表'] : [];
  const checked = sources.filter(source => source.state === 'checked');
  if (!offline && groups.length && checked.length) {
    notes.push(checked.map(source => source.name).join('・') + 'の時刻表を更新確認済み');
  }
  if (!offline) {
    for (const source of sources.filter(s => s.state !== 'checked')) {
      if (source.state === 'partial') notes.push(source.name + 'の一部の時刻表を取得できませんでした');
      else notes.push(source.name + (source.state === 'cached' ? 'は保存済み時刻表を表示' : 'の時刻表を取得できませんでした'));
    }
  }
  if (stationOnly.length) notes.push('時刻表データ未対応の鉄道駅も表示しています');
  if (stationError) notes.push('駅位置データを読み込めませんでした');
  if (!groups.length && !stationOnly.length && (offline || sources.some(source => source.state !== 'unavailable'))) {
    notes.push('この半径内で表示できる発車予定が見つかりませんでした');
    if (sources.length) {
      notes.push('検索対象の時刻表は ' + sources.map(source => source.name).join('・') + ' です');
    }
  }
  if (!sources.length) notes.push('選んだ交通種別の時刻表データは未登録です');
  if (!groups.length && !stationOnly.length && !stationError && currentSearch?.modes.includes('rail')) {
    notes.push('半径 ' + currentSearch.radius + ' m 内に駅が見つかりませんでした。半径を広げるか、駅名で検索できます');
  }
  if (currentSearch?.accuracy > currentSearch.radius) {
    notes.push('現在地の測位精度は約 ' + Math.round(currentSearch.accuracy) + ' m です');
  }
  status.textContent = notes.join('。 ');
  const makeCard = group => {
    const article = node('article', '', 'card');
    const header = node('header');
    const type = group.mode === 'rail' ? '電車' : 'バス';
    header.append(node('h3', group.stop), node('span', type + ' ・ ' + group.distance + ' m', 'badge ' + group.mode));
    const route = node('p', '', 'route');
    const count = node('div', '', 'count');
    const meta = node('div', '', 'meta');
    const links = node('div', '', 'links');
    article.append(header, route, count, meta, links);
    return {article, group, route, count, meta, links};
  };
  cards = [];
  results.replaceChildren(...Array.from(stops.values(), (station, index) => {
    station.sort((a, b) => a.departures[0].departure - b.departures[0].departure);
    const place = node('details', '', 'station');
    place.open = index === 0;
    const type = station[0].mode === 'rail' ? '電車' : 'バス';
    const summary = node('summary', station[0].stop);
    summary.append(node('small', type + ' ・ ' + Math.min(...station.map(g => g.distance)) +
      ' m ・ ' + station.length + '方面'));
    const grid = node('div', '', 'station-grid');
    const stationCards = station.map(makeCard);
    cards.push(...stationCards);
    grid.append(...stationCards.map(card => card.article));
    place.append(summary, grid);
    place.addEventListener('toggle', tick);
    return place;
  }), ...stationOnly.map(stationCard));
  tick();
}
function key(search) {
  const {lat, lon, radius, modes} = search;
  return [lat, lon, radius, ...modes].join('/');
}
function remember(search) {
  const entries = read('trail-history', []).filter(entry => key(entry) !== key(search));
  write('trail-history', [{...search, date: Date.now()}, ...entries].slice(0, 20));
}
async function search(point, request = ++revision, stationName = null) {
  const options = stationName ? {radius: 800, modes: ['rail']} : settings();
  if (!options.modes.length) {
    status.textContent = '電車かバスを選択してください。';
    return;
  }
  const location = {...point, lat: Number(point.lat.toFixed(4)), lon: Number(point.lon.toFixed(4)), ...options};
  currentSearch = location;
  const stations = nearbyRailStations(location)
    .then(list => [stationName ? list.filter(station => station.name === stationName) : list, false], () => [[], true]);
  if (!stationName) write('trail-settings', options);
  cards = [];
  response = null;
  results.replaceChildren();
  byId('result-count').textContent = '';
  status.textContent = '時刻表の更新を確認中…';
  if (!stationName) remember(location);
  if (options.modes.includes('rail')) {
    stations.then(stationData => {
      if (request === revision && !response) {
        show({groups: [], sources: [], searchedAt: Date.now() / 1000}, false, ...stationData);
        if (stationData[0].length) status.textContent = '近くの鉄道駅を表示しています。発車時刻表を確認中…';
      }
    });
  }
  try {
    const result = await fetch('/api/nearby', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({lat: location.lat, lon: location.lon, ...options}),
      signal: typeof AbortSignal !== 'undefined' ? AbortSignal.timeout?.(26000) : undefined,
    });
    if (!result.ok) throw new Error();
    const data = await result.json();
    if (stationName) data.groups = data.groups.filter(group => group.stop.replace(/駅$/, '') === stationName);
    const stationData = await stations;
    if (request !== revision) return;
    const cache = read('trail-results', []);
    if (!data.sources.length || data.sources.every(source => source.state === 'unavailable')) {
      const previous = cache.find(entry => entry.key === key(location) && Date.now()/1000 - entry.data.searchedAt < 86400);
      if (previous) { show(previous.data, true, ...stationData); return; }
    }
    const cacheable = data.sources.filter(source => source.browserCache !== false);
    if (cacheable.some(source => source.state !== 'unavailable')) {
      const entries = cache.filter(entry => entry.key !== key(location));
      const providers = new Set(cacheable.map(source => source.name));
      const cachedData = {...data, sources: cacheable, groups: data.groups.filter(group => providers.has(group.provider))};
      write('trail-results', [{key: key(location), data: cachedData}, ...entries].slice(0, 5));
    }
    show(data, false, ...stationData);
  } catch {
    const stationData = await stations;
    if (request !== revision) return;
    const entry = read('trail-results', []).find(item =>
      item.key === key(location) && Date.now()/1000 - item.data.searchedAt < 86400
    );
    if (entry) show(entry.data, true, ...stationData);
    else {
      show({groups: [], sources: [], searchedAt: Date.now() / 1000}, false, ...stationData);
      status.textContent = '時刻表を取得できませんでした。 ' + status.textContent;
    }
  }
}
function locate() {
  if (!settings().modes.length) {
    status.textContent = '電車かバスを選択してください。';
    return;
  }
  if (!window.isSecureContext || !navigator.geolocation) {
    status.textContent = '現在地検索にはHTTPSでのアクセスと位置情報の許可が必要です。';
    return;
  }
  const request = ++revision;
  byId('locate').disabled = true;
  status.textContent = '現在地を取得中…';
  navigator.geolocation.getCurrentPosition(({coords}) => {
    byId('locate').disabled = false;
    if (request === revision) search({lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy, label: '現在地'}, request);
  }, error => {
    byId('locate').disabled = false;
    if (request === revision) status.textContent = error.code === 1
      ? '位置情報の利用が許可されていません。Safariのサイト設定を確認してください。'
      : '現在地を取得できませんでした。時間をおいて再検索してください。';
  }, {enableHighAccuracy: true, maximumAge: 0, timeout: 12000});
}
function showHistory() {
  const entries = read('trail-history', []).filter(entry => entry.label === '現在地');
  byId('history-clear').hidden = !entries.length;
  byId('history-list').replaceChildren(...(entries.length ? entries.map(entry => {
    const button = node('button', entry.label + ' ・ 半径 ' + entry.radius + ' m', 'history-item');
    const types = entry.modes.map(mode => mode === 'rail' ? '電車' : 'バス').join('・');
    button.append(node('small', new Date(entry.date).toLocaleString('ja-JP') + ' ・ ' + types +
      (entry.label === '現在地' ? ' ・ ' + entry.lat + ', ' + entry.lon : '')));
    button.addEventListener('click', () => {
      history.close();
      applySettings(entry);
      search({...entry, fromHistory: true});
    });
    return button;
  }) : [node('p', '検索履歴はありません。')]));
}

const cacheVersion = 'trail-cache-v8';
if (read('trail-cache-version', '') !== cacheVersion) {
  write('trail-results', null);
  write('trail-history', read('trail-history', []).filter(entry => entry.label === '現在地'));
  write('trail-cache-version', cacheVersion);
}
applySettings(read('trail-settings', settings()));
status.textContent = '現在地を使って、近くの駅やバス停を探せます。';
byId('settings').addEventListener('submit', event => {
  event.preventDefault();
  locate();
});
byId('station-search').addEventListener('submit', async event => {
  event.preventDefault();
  const request = ++revision;
  const query = byId('station-name').value.trim().normalize('NFKC').replace(/駅$/, '');
  if (!query) return;
  cards = [];
  response = null;
  currentSearch = null;
  results.replaceChildren();
  byId('result-count').textContent = '';
  status.textContent = '駅名を検索中…';
  try {
    const matches = new Map();
    for (const [name, route, operator, lat, lon] of await loadStations()) {
      if (name.normalize('NFKC').includes(query)) {
        matches.set(JSON.stringify([name, route, operator]), {name, route, operator, lat, lon});
      }
    }
    if (request !== revision) return;
    const stations = [...matches.values()].sort((a, b) => Number(b.name === query) - Number(a.name === query));
    const exact = stations.filter(station => station.name === query);
    if (exact.length && exact.every(station =>
      Math.abs(station.lat - exact[0].lat) < 0.003 && Math.abs(station.lon - exact[0].lon) < 0.003
    )) {
      search({...exact[0], label: '駅名検索'}, request, query);
      return;
    }
    results.replaceChildren(...stations.slice(0, 50).map(stationCard));
    status.textContent = stations.length > 50 ? '駅名を追加すると候補を絞れます。'
      : stations.length ? '' : '該当する駅名が見つかりませんでした。';
  } catch {
    if (request === revision) status.textContent = '駅位置データを読み込めませんでした。';
  }
});
byId('history-open').addEventListener('click', () => { showHistory(); history.showModal(); });
byId('history-close').addEventListener('click', () => history.close());
byId('history-clear').addEventListener('click', () => {
  write('trail-history', null);
  write('trail-results', null);
  showHistory();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    tick();
    if (response && currentSearch && Date.now()/1000 - response.searchedAt > 1800 &&
        key({...currentSearch, ...settings()}) === key(currentSearch)) search(currentSearch);
  }
});
setInterval(tick, 250);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error);
