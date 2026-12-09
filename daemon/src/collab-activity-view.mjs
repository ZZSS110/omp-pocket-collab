// SPDX-License-Identifier: Apache-2.0
// Independent output validation; kept within the packaged daemon.
const toolNames = new Set([
  'bash','read','write','edit','grep','glob','find','ls','lsp','ast_grep',
  'ast_edit','web_search','fetch','python','eval','task','todo','goal',
  'checkpoint','ask','plan','other',
]);
const states = new Set(['running','progress','done','error','unconfirmed']);
const outputs = new Set(['text','media','mixed','other']);
const MAX_ROWS = 24;
const validInt = x => Number.isSafeInteger(x) && x >= 0;
const isDict = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const safeTool = s => toolNames.has(s) ? s : 'other';
const validModel = s => typeof s === 'string' && s.length <= 64 &&
  /^(?:gpt-|o[1-9](?:-|$)|claude-|gemini-|deepseek-|qwen|grok-|llama|mistral|kimi-|glm-|minimax-)[a-z0-9._:+-]*$/i.test(s) &&
  !/[^A-Za-z0-9._:+-]/.test(s) && !/[.]{2}|(?:api[_-]?key|secret|token|sk[-_])/i.test(s);
const contextNumbers = (tokens, window) => validInt(tokens) && validInt(window) &&
  tokens <= 1000000000 && window > 0 && window <= 1000000000 ? {tokens, window} : undefined;

/** Strict projection at every outward boundary. Malformed/unsupported blocks
 * are omitted and cannot invalidate the room's ordinary text transcript. */
export function sanitizeActivity(x) {
  if (!isDict(x) || x.v !== 1 || !validInt(x.revision) ||
      !Array.isArray(x.tools) || x.tools.length > MAX_ROWS) return undefined;
  const tools = []; let previous = 0;
  for (const row of x.tools) {
    if (!isDict(row) || !validInt(row.id) || row.id <= previous || !states.has(row.state)) return undefined;
    const out = {id:row.id, name:safeTool(row.name), state:row.state};
    if ((row.state === 'done' || row.state === 'error') && outputs.has(row.output)) out.output = row.output;
    tools.push(out); previous = row.id;
  }
  const result = {v:1, revision:x.revision, tools};
  if (validModel(x.model)) result.model = x.model;
  if (isDict(x.context)) {
    const c = contextNumbers(x.context.tokens, x.context.window);
    if (c) result.context = c;
  }
  return result;
}

