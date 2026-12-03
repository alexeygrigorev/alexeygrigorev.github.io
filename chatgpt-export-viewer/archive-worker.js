// Local port of ConversationService from chatgpt-data-viewer (b2281e0).
// zip.js 2.25.1 legacy browser build. See zip-LICENSE.txt.
importScripts('./zip.min.js');

const MAX_JSON_BYTES = 384 * 1024 * 1024;
const MAX_ZIP_BYTES = 16 * 1024 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 100000;
const MIN_YEAR = 2000;
const dayMs = 86400000;
const decoder = new TextDecoder('utf-8', { fatal: true });
const exportName = /(?:^|\/)conversations(?:[-_]\d+)?\.json$/i;
let archive;

class ArchiveError extends Error {}

function isoTime(value) {
  const millis = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  const date = new Date(millis);
  const year = date.getUTCFullYear();
  if (!Number.isFinite(year) || year < MIN_YEAR || year > new Date().getUTCFullYear() + 1) return null;
  return date.toISOString();
}

function asString(value) {
  return typeof value === 'string' ? value : '';
}

function messageContent(message) {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content?.parts)) return asString(content?.text);
  return content.parts.map(part => (
    typeof part === 'string' ? part : asString(part?.text) || asString(part?.content)
  )).filter(Boolean).join('\n');
}

function readMessages(conversation) {
  if (Array.isArray(conversation.messages)) return conversation.messages;
  const mapping = conversation.mapping;
  if (!mapping || typeof mapping !== 'object') return [];
  let nodeId = conversation.current_node;
  if (typeof nodeId === 'string' && Object.hasOwn(mapping, nodeId)) {
    const branch = [];
    const seen = new Set();
    while (typeof nodeId === 'string' && Object.hasOwn(mapping, nodeId) && !seen.has(nodeId)) {
      seen.add(nodeId);
      const node = mapping[nodeId];
      if (node?.message) branch.push(node.message);
      nodeId = node?.parent;
    }
    return branch.reverse();
  }
  return Object.values(mapping).map(node => node?.message).filter(Boolean)
    .sort((a, b) => (a.create_time ?? 0) - (b.create_time ?? 0));
}

function indexConversations(json, next) {
  const records = Array.isArray(json) ? json : json?.conversations;
  if (!Array.isArray(records)) throw new ArchiveError('The conversation file has an unsupported format.');
  for (const raw of records) {
    if (!raw || typeof raw !== 'object' || (!raw.mapping && !Array.isArray(raw.messages))) continue;
    const sourceId = asString(raw.id) || asString(raw.conversation_id);
    if (sourceId && next.seen.has(sourceId)) continue;
    if (sourceId) next.seen.add(sourceId);
    const id = next.conversations.length;
    const title = asString(raw.title).trim() || '(no title)';
    const createTime = isoTime(raw.create_time ?? raw.createTime);
    const messages = readMessages(raw).filter(Boolean).map(message => ({
      role: asString(message.author?.role ?? message.role) || 'unknown',
      name: asString(message.author?.name ?? message.name),
      content: messageContent(message),
    })).filter(message => message.content.trim());
    const model = asString(raw.default_model_slug ?? raw.model);
    const summary = { id, title, createTime, model, messageCount: messages.length };
    next.conversations.push({ summary, messages, titleKey: title.toLowerCase() });
    if (createTime) {
      const day = createTime.slice(0, 10);
      let list = next.byDate.get(day);
      if (!list) {
        list = [];
        next.byDate.set(day, list);
      }
      list.push(summary);
    }
  }
}

function readConversationBytes(entry, remaining) {
  const declared = entry.uncompressedSize;
  if (!Number.isSafeInteger(declared) || declared < 0 || declared > remaining) {
    throw new ArchiveError('This archive exceeds the 384 MiB limit for conversation JSON.');
  }
  const bytes = new Uint8Array(declared);
  let length = 0;
  const destination = new WritableStream({
    write(chunk) {
      if (length + chunk.byteLength > declared) {
        throw new ArchiveError('A conversation file has an invalid ZIP size.');
      }
      bytes.set(chunk, length);
      length += chunk.byteLength;
    },
  });
  return entry.getData(destination, { checkSignature: true, useWebWorkers: false }).then(() => {
    if (length !== declared) throw new ArchiveError('A conversation file is incomplete.');
    return bytes;
  });
}

async function open(file) {
  if (!file?.size) throw new ArchiveError('Choose the ZIP file you downloaded from ChatGPT.');
  if (file.size > MAX_ZIP_BYTES) throw new ArchiveError('This ZIP exceeds the 16 GiB archive limit.');
  const next = { conversations: [], byDate: new Map(), seen: new Set() };
  const reader = new zip.ZipReader(new zip.BlobReader(file), { useWebWorkers: false });
  try {
    let count = 0;
    let parts = 0;
    let remaining = MAX_JSON_BYTES;
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > MAX_ZIP_ENTRIES) throw new ArchiveError('This ZIP has too many files.');
      const path = entry.filename.replaceAll('\\', '/');
      if (entry.directory || !exportName.test(path) || path.startsWith('__MACOSX/')) continue;
      if (entry.encrypted) throw new ArchiveError('Open an unencrypted ChatGPT export ZIP.');
      const bytes = await readConversationBytes(entry, remaining);
      remaining -= bytes.byteLength;
      let json;
      try {
        json = JSON.parse(decoder.decode(bytes));
      } catch {
        throw new ArchiveError('A conversation JSON file could not be read. Try a fresh export.');
      }
      indexConversations(json, next);
      parts++;
    }
    if (!parts) {
      throw new ArchiveError('No conversation JSON files found. Choose the original ChatGPT export ZIP.');
    }
    if (!next.conversations.length) throw new ArchiveError('There are no conversations to display in this export.');
    for (const summaries of next.byDate.values()) summaries.sort(newestFirst);
    const dates = Array.from(next.byDate.keys()).sort();
    archive = next;
    return {
      totalConversations: archive.conversations.length,
      dateRange: { start: dates[0] ?? null, end: dates.at(-1) ?? null },
    };
  } finally {
    await reader.close();
  }
}

function newestFirst(left, right) {
  return (right.createTime ?? '').localeCompare(left.createTime ?? '');
}

function contribution(year) {
  const days = [];
  let total = 0;
  let max = 0;
  for (let time = Date.UTC(year, 0, 1); time < Date.UTC(year + 1, 0, 1); time += dayMs) {
    const date = new Date(time).toISOString().slice(0, 10);
    const count = archive.byDate.get(date)?.length ?? 0;
    days.push({ date, count });
    total += count;
    max = Math.max(max, count);
  }
  return { year, days, max, total };
}

function search(query, limit) {
  const terms = [...new Set(query.toLowerCase().trim().split(/\s+/u))].slice(0, 24);
  const results = [];
  for (const conversation of archive.conversations) {
    const hits = terms.map(term => conversation.titleKey.includes(term) ? 3 : 0);
    if (hits.some(hit => !hit)) {
      for (const message of conversation.messages) {
        const lower = message.content.toLowerCase();
        for (let index = 0; index < terms.length; index++) {
          if (!hits[index] && lower.includes(terms[index])) hits[index] = 1;
        }
        if (hits.every(Boolean)) break;
      }
    }
    if (hits.every(Boolean)) {
      results.push({ summary: conversation.summary, score: hits.reduce((sum, hit) => sum + hit, 0) });
    }
  }
  return {
    results: results.sort((left, right) => right.score - left.score || newestFirst(left.summary, right.summary))
      .slice(0, limit).map(result => result.summary),
  };
}

const operations = {
  open,
  contribution,
  conversations: date => ({ conversations: archive.byDate.get(date) ?? [] }),
  conversation(id) {
    const conversation = archive.conversations[id];
    return { ...conversation.summary, messages: conversation.messages };
  },
  recent: () => ({ conversations: archive.conversations.map(row => row.summary).sort(newestFirst).slice(0, 50) }),
  search,
};

self.onmessage = async ({ data: { id, action, args } }) => {
  try {
    self.postMessage({ id, result: await operations[action](...args) });
  } catch (error) {
    const message = error instanceof ArchiveError
      ? error.message
      : action === 'open'
        ? 'This ZIP could not be opened. Check that the download finished and try a fresh export.'
        : 'The viewer could not read this part of the archive.';
    self.postMessage({ id, error: message });
  }
};
