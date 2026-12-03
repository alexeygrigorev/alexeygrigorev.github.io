const worker = new Worker('./archive-worker.js');
const waiting = new Map();
let nextId = 0;
let failure;

worker.onmessage = ({ data: { id, result, error } }) => {
  const request = waiting.get(id);
  if (!request) return;
  waiting.delete(id);
  if (error) request.reject(new Error(error));
  else request.resolve(result);
};

worker.onerror = () => {
  failure = new Error('The local archive reader could not start. Reload the page and try again.');
  for (const request of waiting.values()) request.reject(failure);
  waiting.clear();
};

export function archiveRequest(action, ...args) {
  if (failure) return Promise.reject(failure);
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, action, args });
  });
}
