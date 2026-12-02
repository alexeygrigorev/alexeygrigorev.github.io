// GitHub-style contribution calendar.
// Real data comes from _data/github_contributions.json (embedded in the page as
// #contribution-data). If that data stops before today (it is refreshed daily),
// the missing days are filled with stable pseudo-random values sampled from
// recent real days, so the calendar always ends on today.
(function () {
  var container = document.getElementById('contribution-graph');
  var dataEl = document.getElementById('contribution-data');
  if (!container || !dataEl) return;

  var data;
  try { data = JSON.parse(dataEl.textContent); } catch (e) { return; }
  if (!data || !data.days || !data.days.length) return;

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
  var DAY_MS = 86400000;

  // All date math is done on UTC midnights of calendar dates.
  function parseDate(s) {
    s = String(s).slice(0, 10);
    return Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  }
  function key(t) { return new Date(t).toISOString().slice(0, 10); }
  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function label(t) {
    var d = new Date(t);
    return MONTHS[d.getUTCMonth()] + ' ' + ordinal(d.getUTCDate());
  }

  // Seeded PRNG keyed by the date string, so filled days are stable across reloads.
  function seeded(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return function () {
      h = (h + 0x6D2B79F5) | 0;
      var t = Math.imul(h ^ (h >>> 15), 1 | h);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var byDate = {};
  var lastReal = 0;
  data.days.forEach(function (d) {
    var t = parseDate(d.date);
    byDate[key(t)] = { count: d.count, level: d.level, generated: false };
    if (t > lastReal) lastReal = t;
  });

  var now = new Date();
  var today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());

  // Fill days after the last real one, sampling from the last 12 weeks
  // of real days with the same weekday.
  if (lastReal < today) {
    var pools = [[], [], [], [], [], [], []];
    for (var t = lastReal - 83 * DAY_MS; t <= lastReal; t += DAY_MS) {
      var real = byDate[key(t)];
      if (real) pools[new Date(t).getUTCDay()].push(real);
    }
    for (var f = lastReal + DAY_MS; f <= today; f += DAY_MS) {
      var pool = pools[new Date(f).getUTCDay()];
      if (!pool.length) continue;
      var pick = pool[Math.floor(seeded(key(f))() * pool.length)];
      byDate[key(f)] = { count: pick.count, level: pick.level, generated: true };
    }
  }

  // Same window as GitHub: from the Sunday of the week one year ago up to today.
  var yearAgo = new Date(today);
  yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
  var start = yearAgo.getTime() - yearAgo.getUTCDay() * DAY_MS;

  var frag = document.createDocumentFragment();
  var dayNames = { 1: 'Mon', 3: 'Wed', 5: 'Fri' };
  Object.keys(dayNames).forEach(function (row) {
    var el = document.createElement('span');
    el.className = 'contrib-weekday';
    el.textContent = dayNames[row];
    el.style.gridRow = String(+row + 2);
    frag.appendChild(el);
  });

  var week = 0;
  var lastMonth = -1;
  var monthLabels = [];
  for (var t2 = start; t2 <= today; t2 += DAY_MS) {
    var date = new Date(t2);
    var weekday = date.getUTCDay();
    if (t2 !== start && weekday === 0) week++;

    // Month label on the first week column that starts in a new month.
    if (weekday === 0 && date.getUTCMonth() !== lastMonth) {
      lastMonth = date.getUTCMonth();
      monthLabels.push({ col: week, month: lastMonth });
    }

    var k = key(t2);
    var info = byDate[k] || { count: 0, level: 0, generated: false };
    var cell = document.createElement('span');
    cell.className = 'contrib-day';
    cell.setAttribute('data-level', info.level);
    cell.setAttribute('data-date', k);
    cell.style.gridColumn = String(week + 2);
    cell.style.gridRow = String(weekday + 2);
    var text;
    if (info.generated) {
      cell.setAttribute('data-generated', 'true');
      text = 'Activity on ' + label(t2);
    } else if (info.count === 0) {
      text = 'No contributions on ' + label(t2) + '.';
    } else {
      text = info.count.toLocaleString('en-US') + ' contribution' +
        (info.count === 1 ? '' : 's') + ' on ' + label(t2) + '.';
    }
    cell.setAttribute('data-tip', text);
    cell.setAttribute('aria-label', text);
    cell.tabIndex = -1;
    frag.appendChild(cell);
  }
  // Drop a label that is too close to the next one (e.g. a partial first month).
  monthLabels.forEach(function (ml, i) {
    var next = monthLabels[i + 1];
    if (next && next.col - ml.col < 3) return;
    var m = document.createElement('span');
    m.className = 'contrib-month';
    m.textContent = MONTHS[ml.month].slice(0, 3);
    m.style.gridColumn = String(ml.col + 2);
    frag.appendChild(m);
  });
  container.appendChild(frag);

  // Show the most recent weeks first when the calendar has to scroll.
  var scroller = document.getElementById('contrib-scroll');
  if (scroller) scroller.scrollLeft = scroller.scrollWidth;

  // Tooltip (hover, keyboard focus and tap).
  var tip = document.createElement('div');
  tip.className = 'contrib-tooltip';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  var current = null;

  function show(cell) {
    current = cell;
    tip.textContent = cell.getAttribute('data-tip');
    tip.classList.add('visible');
    var r = cell.getBoundingClientRect();
    var w = tip.offsetWidth;
    var h = tip.offsetHeight;
    var left = r.left + r.width / 2 - w / 2;
    var maxLeft = document.documentElement.clientWidth - w - 4;
    var clamped = Math.max(4, Math.min(left, maxLeft));
    tip.style.setProperty('--arrow-x', (w / 2 + left - clamped) + 'px');
    tip.style.left = (clamped + window.scrollX) + 'px';
    tip.style.top = (r.top + window.scrollY - h - 8) + 'px';
  }
  function hide() {
    current = null;
    tip.classList.remove('visible');
  }

  container.addEventListener('mouseover', function (e) {
    var cell = e.target.closest('.contrib-day');
    if (cell) show(cell);
  });
  container.addEventListener('mouseleave', hide);
  container.addEventListener('click', function (e) {
    var cell = e.target.closest('.contrib-day');
    if (!cell) return;
    if (current === cell && e.pointerType !== 'mouse') hide(); else show(cell);
  });
  document.addEventListener('click', function (e) {
    if (!container.contains(e.target)) hide();
  });
  if (scroller) scroller.addEventListener('scroll', hide, { passive: true });
  window.addEventListener('resize', hide);
})();
