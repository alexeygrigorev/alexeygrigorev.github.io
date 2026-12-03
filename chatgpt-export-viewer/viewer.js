// Adapted from alexeygrigorev/chatgpt-data-viewer frontend/src/app.js, b2281e0.
import { archiveRequest } from './archive-client.js';

const state = {
  stats: null,
  contribution: null,
  allContributions: {},
  selectedDate: null,
  selectedConversation: null,
  conversations: [],
  recent: [],
  availableYears: [],
  selectedYear: null,
  searchQuery: '',
  searchResults: [],
  isSearching: false,
  tooltipLocked: false,
};

const elements = {
  app: document.querySelector('#app'),
  opener: document.querySelector('.archive-opener'),
  choose: document.querySelector('#choose-archive'),
  file: document.querySelector('#archive-file'),
  status: document.querySelector('#archive-status'),
  error: document.querySelector('#archive-error'),
};
let loading = false;
let interaction = 0;
let transcriptRequest = 0;

elements.choose.addEventListener('click', () => elements.file.click());
elements.file.addEventListener('change', () => {
  openArchive(elements.file.files[0]);
  elements.file.value = '';
});

function hasFiles(event) {
  return event.dataTransfer?.types.includes('Files');
}

document.addEventListener('dragover', event => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  elements.opener.classList.add('is-drop-target');
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) elements.opener.classList.remove('is-drop-target');
});
document.addEventListener('drop', event => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  elements.opener.classList.remove('is-drop-target');
  openArchive(event.dataTransfer.files[0]);
});

async function openArchive(file) {
  if (!file || loading) return;
  loading = true;
  interaction++;
  transcriptRequest++;
  elements.choose.disabled = true;
  elements.error.hidden = true;
  elements.status.hidden = false;
  elements.status.textContent = 'Opening the archive on this device…';
  elements.app.inert = true;
  try {
    const stats = await archiveRequest('open', file);
    await loadData(stats);
    elements.status.hidden = true;
    elements.choose.textContent = 'Open another ZIP';
    elements.app.hidden = false;
    elements.app.inert = false;
    const calendar = elements.app.querySelector('.contribution-section');
    calendar.scrollLeft = calendar.scrollWidth;
    document.getElementById('searchInput').focus({ preventScroll: true });
  } catch (error) {
    elements.status.hidden = true;
    elements.error.textContent = error.message;
    elements.error.hidden = false;
    if (state.stats) {
      state.isSearching = false;
      render();
    }
  } finally {
    elements.app.inert = false;
    elements.choose.disabled = false;
    loading = false;
  }
}

async function loadData(stats) {
  const endYear = stats.dateRange.end ? Number(stats.dateRange.end.slice(0, 4)) : null;
  const startYear = stats.dateRange.start ? Number(stats.dateRange.start.slice(0, 4)) : null;
  const currentYear = new Date().getFullYear();
  const selectedYear = endYear !== null && endYear < currentYear - 1 ? endYear : null;
  const yearsToLoad = [...new Set([currentYear, currentYear - 1, selectedYear].filter(year => year !== null))];
  const [contributions, recent] = await Promise.all([
    Promise.all(yearsToLoad.map(year => archiveRequest('contribution', year))),
    archiveRequest('recent'),
  ]);
  Object.assign(state, {
    stats,
    selectedYear,
    contribution: contributions.find(item => item.year === (selectedYear ?? currentYear)),
    allContributions: Object.fromEntries(contributions.map(item => [item.year, item])),
    availableYears: endYear === null ? [] : Array.from({ length: endYear - startYear + 1 }, (_, idx) => startYear + idx),
    recent: recent.conversations,
    selectedDate: null,
    selectedConversation: null,
    conversations: [],
    searchQuery: '',
    searchResults: [],
    isSearching: false,
  });
  render();
}

async function loadConversations(date) {
  const request = ++interaction;
  transcriptRequest++;
  try {
    const result = await archiveRequest('conversations', date);
    if (request !== interaction) return;
    state.selectedDate = date;
    state.conversations = result.conversations;
    state.selectedConversation = null;
    state.searchQuery = '';
    state.searchResults = [];
    state.isSearching = false;
    render();
    const next = elements.app.querySelector(`.day-cell[data-date="${date}"]`);
    next?.focus({ preventScroll: true });
  } catch (error) {
    showInteractionError(error);
  }
}

async function loadConversation(id) {
  const request = ++transcriptRequest;
  try {
    const result = await archiveRequest('conversation', id);
    if (request !== transcriptRequest) return;
    state.selectedConversation = result;
    render();
    const detail = document.getElementById('detail-title');
    detail?.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 900px)').matches) {
      detail?.scrollIntoView({ block: 'nearest' });
    }
  } catch (error) {
    if (request === transcriptRequest) showInteractionError(error);
  }
}

function showInteractionError(error) {
  elements.error.textContent = error.message;
  elements.error.hidden = false;
}

// Render functions
function render() {
  if (!state.stats || !state.contribution) {
    elements.app.innerHTML = '<div class="loading">Loading...</div>';
    return;
  }

  const calendar = elements.app.querySelector('.contribution-section');
  const previousPosition = calendar?.scrollLeft;
  elements.app.innerHTML = `
    <div class="viewer-toolbar">
      <div class="year-selector" aria-label="Activity period">
        <button type="button" data-action="year" data-year="" aria-pressed="${state.selectedYear === null}"
                class="${state.selectedYear === null ? 'active' : ''}">Last 12 months</button>
        ${state.availableYears.map(y => `
          <button type="button" data-action="year" data-year="${y}" aria-pressed="${state.selectedYear === y}"
                  class="${state.selectedYear === y ? 'active' : ''}">${y}</button>
        `).join('')}
      </div>
    </div>

    <div class="stats">
      <div class="stat">
        <div class="stat-label">Conversations</div>
        <div class="stat-value">${getVisibleCount().toLocaleString()}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Date Range</div>
        <div class="stat-value" style="font-size: 1rem;">${getVisibleDateRange()}</div>
      </div>
    </div>

    <div class="contribution-section">
      ${renderContributionGrid()}
      <div class="contribution-legend">
        <span>Less</span>
        <div class="legend-box" style="background: var(--contrib-0)"></div>
        <div class="legend-box" style="background: var(--contrib-1)"></div>
        <div class="legend-box" style="background: var(--contrib-2)"></div>
        <div class="legend-box" style="background: var(--contrib-3)"></div>
        <div class="legend-box" style="background: var(--contrib-4)"></div>
        <span>More</span>
      </div>
    </div>

    <div class="search-section">
      <form class="search-box" role="search">
        <input type="search" id="searchInput" aria-label="Search conversations"
               placeholder="Search conversations…" value="${escapeHtml(state.searchQuery)}" maxlength="160" />
        <button type="submit">Search</button>
        ${state.searchQuery ? '<button type="button" class="search-clear" data-action="clearSearch" aria-label="Clear search">×</button>' : ''}
      </form>
    </div>

    <div id="tooltip" class="tooltip"></div>

    <div class="main-content">
      ${state.searchQuery ? renderSearchResults() : renderConversationList()}
      ${renderConversationDetail()}
    </div>
  `;
  const nextCalendar = elements.app.querySelector('.contribution-section');
  nextCalendar.scrollLeft = previousPosition ?? nextCalendar.scrollWidth;
}

function getVisibleCount() {
  return visibleDays().reduce((sum, day) => sum + day.count, 0);
}

function getVisibleDateRange() {
  const days = visibleDays();
  if (!days.length) return 'Unavailable';
  return `${days[0].date.slice(0, 7)} → ${days.at(-1).date.slice(0, 7)}`;
}

function visibleDays() {
  const year = state.selectedYear;
  if (year !== null) return state.allContributions[year]?.days ?? [];
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  const end = now.toISOString().slice(0, 10);
  return [now.getUTCFullYear() - 1, now.getUTCFullYear()]
    .flatMap(year => state.allContributions[year]?.days ?? [])
    .filter(day => day.date >= start.toISOString().slice(0, 10) && day.date <= end);
}

function renderContributionGrid() {
  const days = visibleDays();
  if (!days.length) return '';
  const leading = new Date(days[0].date + 'T12:00:00Z').getUTCDay();
  const empty = '<span class="day-padding" aria-hidden="true"></span>';
  const labels = [];
  let previousMonth = '';
  for (const [index, day] of days.entries()) {
    const month = day.date.slice(0, 7);
    if (previousMonth === month) continue;
    labels.push(`<span style="left: ${Math.floor((index + leading) / 7) * 13 + 4}px">${new Date(day.date + 'T12:00:00Z')
      .toLocaleString('en', { month: 'short', timeZone: 'UTC' })}</span>`);
    previousMonth = month;
  }
  const cells = days.map(({ date, count }) => {
    const level = count >= 10 ? 4 : count >= 6 ? 3 : count >= 3 ? 2 : count > 0 ? 1 : 0;
    const label = `${date}, ${count} ${count === 1 ? 'conversation' : 'conversations'}`;
    const classic = `class="day-cell level-${level}" data-date="${date}" data-count="${count}"`;
    return count
      ? `<button type="button" class="day-cell level-${level} ${state.selectedDate === date ? 'selected' : ''}"
          data-date="${date}" data-count="${count}" aria-label="${label}" aria-pressed="${state.selectedDate === date}"></button>`
      : `<span ${classic} aria-hidden="true"></span>`;
  }).join('');
  return `<div class="activity-calendar" aria-label="Conversation activity calendar">
      <div class="weekday-labels" aria-hidden="true"><span>Mon</span><span>Wed</span><span>Fri</span></div>
      <div class="calendar-weeks">
        <div class="contribution-grid" id="grid">${empty.repeat(leading)}${cells}</div>
        <div class="day-labels" aria-hidden="true">${labels.join('')}</div>
      </div>
    </div>`;
}

function renderConversationList() {
  const header = `
    <div class="panel-header">
      <span>${state.selectedDate ? `Conversations for ${state.selectedDate}` : 'Recent conversations'}</span>
      ${state.selectedDate ? `<button class="panel-close" type="button" data-action="clearDate" aria-label="Clear date filter">×</button>` : ''}
    </div>
  `;

  const visible = state.selectedDate ? state.conversations : state.recent;
  if (visible.length === 0) {
    return `
      <div class="conversation-list-panel">
        ${header}
        <div class="empty-state">No conversations found for this date</div>
      </div>
    `;
  }

  const items = visible.map(c => `
    <button class="conversation-item ${state.selectedConversation?.id === c.id ? 'active' : ''}"
         type="button" data-action="conversation" data-id="${c.id}">
      <div class="conversation-title">${escapeHtml(c.title)}</div>
      <div class="conversation-meta">
        <span>${escapeHtml(c.model) || 'unknown'}</span>
        <span>${c.messageCount} messages</span>
      </div>
    </button>
  `).join('');

  return `
    <div class="conversation-list-panel">
      ${header}
      <div class="conversation-list">${items}</div>
    </div>
  `;
}

function renderConversationDetail() {
  if (!state.selectedConversation) {
    return `
      <div class="conversation-detail">
        <div class="empty-state">Select a conversation to view messages</div>
      </div>
    `;
  }

  const c = state.selectedConversation;
  const messages = c.messages
    .filter(m => m.content && m.content.trim() !== '')
    .map(m => `
    <div class="message ${['user', 'assistant', 'system'].includes(m.role) ? m.role : ''}">
      <div class="message-role">${escapeHtml(m.role)}${m.name ? ` (${escapeHtml(m.name)})` : ''}</div>
      <div class="message-content">${escapeHtml(m.content)}</div>
    </div>
  `).join('');

  return `
    <div class="conversation-detail">
      <div class="detail-header">
        <h2 class="detail-title" id="detail-title" tabindex="-1">${escapeHtml(c.title)}</h2>
        <div class="detail-meta">
          ${c.model ? `Model: ${escapeHtml(c.model)} • ` : ''}
          Created: ${formatDateTime(c.createTime)}
        </div>
        <button class="save-link" type="button" data-action="download">Download Markdown</button>
      </div>
      <div class="messages">${messages || '<p class="empty-state">No text messages in this conversation.</p>'}</div>
    </div>
  `;
}

function renderSearchResults() {
  const header = `
    <div class="panel-header" role="status">
      <span>Search results for "${escapeHtml(state.searchQuery)}"</span>
      <button class="panel-close" type="button" data-action="clearSearch" aria-label="Clear search">×</button>
    </div>
  `;

  if (state.isSearching) {
    return `
      <div class="conversation-list-panel">
        ${header}
        <div class="empty-state" role="status">Searching…</div>
      </div>
    `;
  }

  if (state.searchResults.length === 0) {
    return `
      <div class="conversation-list-panel">
        ${header}
        <div class="empty-state" role="status">No results found</div>
      </div>
    `;
  }

  const items = state.searchResults.map(r => `
    <button class="conversation-item ${state.selectedConversation?.id === r.id ? 'active' : ''}"
         type="button" data-action="conversation" data-id="${r.id}">
      <div class="conversation-title">${escapeHtml(r.title)}</div>
      <div class="conversation-meta">
        <span>${escapeHtml(r.model) || 'unknown'}</span>
        <span>${r.createTime?.slice(0, 10) ?? 'Date unavailable'}</span>
      </div>
    </button>
  `).join('');

  return `
    <div class="conversation-list-panel">
      ${header}
      <div class="conversation-list">${items}</div>
    </div>
  `;
}

function escapeHtml(text) {
  const characters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(text ?? '').replace(/[&<>"']/g, character => characters[character]);
}

function formatDateTime(timestamp) {
  if (!timestamp) return "Unavailable";
  const d = new Date(timestamp);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

const handlers = {
  async year(button) {
    const request = ++interaction;
    transcriptRequest++;
    const year = button.dataset.year ? Number(button.dataset.year) : null;
    try {
      if (year !== null && !state.allContributions[year]) {
        state.allContributions[year] = await archiveRequest('contribution', year);
      }
      if (request !== interaction) return;
      Object.assign(state, {
        selectedYear: year,
        selectedDate: null,
        conversations: [],
        selectedConversation: null,
        searchQuery: '',
        searchResults: [],
        isSearching: false,
      });
      render();
      elements.app.querySelector('.year-selector [aria-pressed="true"]')?.focus({ preventScroll: true });
    } catch (error) {
      if (request === interaction) showInteractionError(error);
    }
  },
  clearDate() {
    interaction++;
    transcriptRequest++;
    state.selectedDate = null;
    state.conversations = [];
    state.selectedConversation = null;
    state.searchQuery = '';
    state.searchResults = [];
    state.isSearching = false;
    render();
    elements.app.querySelector('.day-cell[type="button"]')?.focus({ preventScroll: true });
  },
  conversation(button) {
    loadConversation(Number(button.dataset.id));
  },
  clearSearch() {
    interaction++;
    transcriptRequest++;
    state.searchQuery = '';
    state.searchResults = [];
    state.selectedConversation = null;
    state.isSearching = false;
    render();
    document.getElementById('searchInput').focus();
  },
  download: downloadConversation,
};

elements.app.addEventListener('click', event => {
  if (loading) return;
  const action = event.target.closest('button[data-action]');
  if (action) handlers[action.dataset.action]?.(action);
  const cell = event.target.closest('button.day-cell');
  if (cell) {
    state.tooltipLocked = true;
    setTimeout(() => { state.tooltipLocked = false; }, 100);
    loadConversations(cell.dataset.date);
  }
});

elements.app.addEventListener('submit', async event => {
  event.preventDefault();
  if (loading) return;
  const query = document.getElementById('searchInput').value.trim();
  if (!query) return handlers.clearSearch();
  const request = ++interaction;
  transcriptRequest++;
  Object.assign(state, { searchQuery: query, isSearching: true, searchResults: [], selectedConversation: null });
  render();
  document.getElementById('searchInput').focus({ preventScroll: true });
  try {
    const result = await archiveRequest('search', query, 50);
    if (request !== interaction) return;
    state.searchResults = result.results;
  } catch (error) {
    if (request === interaction) showInteractionError(error);
  } finally {
    if (request === interaction) {
      state.isSearching = false;
      const hadInputFocus = document.activeElement?.id === 'searchInput';
      // Preserve text typed while the worker was searching.
      const currentValue = hadInputFocus ? document.activeElement.value : null;
      render();
      if (hadInputFocus) {
        const input = document.getElementById('searchInput');
        input.value = currentValue;
        input.focus({ preventScroll: true });
      }
    }
  }
});

function downloadConversation() {
  if (!state.selectedConversation) return;

  const c = state.selectedConversation;

  // Build markdown content
  let md = `# ${c.title}\n\n`;
  md += `**Model:** ${c.model || 'unknown'}  \n`;
  md += `**Created:** ${c.createTime ?? "Unavailable"}  \n\n`;
  md += `---\n\n`;

  for (const m of c.messages) {
    if (!m.content || m.content.trim() === '') continue;

    const role = m.name ? `${m.role} (${m.name})` : m.role;
    md += `## ${role}\n\n`;
    md += `${m.content}\n\n`;
  }

  // Create blob and download
  const blob = new Blob([md], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const fileName = c.title.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 100);
  a.download = `${fileName || 'conversation'}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Tooltip handler
document.addEventListener('mouseover', (e) => {
  if (state.tooltipLocked) return;
  const cell = e.target.closest('.day-cell');
  const tooltip = document.getElementById('tooltip');
  if (!tooltip) return;

  if (cell && cell.dataset.date) {
    const date = new Date(cell.dataset.date + 'T12:00:00');
    const count = parseInt(cell.dataset.count) || 0;
    const formattedDate = date.toLocaleDateString('en-US', {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });

    tooltip.innerHTML = `
      <div class="tooltip-date">${formattedDate}</div>
      <div class="tooltip-count">${count} ${count === 1 ? 'conversation' : 'conversations'}</div>
    `;
    tooltip.classList.add('visible');
  } else {
    tooltip.classList.remove('visible');
  }
}, true);

document.addEventListener('mouseout', (e) => {
  if (e.target.classList.contains('day-cell')) {
    const tooltip = document.getElementById('tooltip');
    if (tooltip) tooltip.classList.remove('visible');
  }
}, true);

document.addEventListener('mousemove', (e) => {
  const tooltip = document.getElementById('tooltip');
  if (tooltip && tooltip.classList.contains('visible')) {
    tooltip.style.left = (e.clientX + 12) + 'px';
    tooltip.style.top = (e.clientY + 12) + 'px';
  }
});
