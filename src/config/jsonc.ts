/**
 * Strips JSONC comments (`//` and `/* ... *\/`) and trailing commas outside string literals.
 */
export function stripJsonc(input: string): string {
  let out = '';
  let i = 0;
  const len = input.length;

  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < len) {
    const ch = input[i];
    const next = i + 1 < len ? input[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      } else if (ch === '\r') {
        out += ch;
      }
      i++;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
      } else {
        if (ch === '\n' || ch === '\r') {
          out += ch;
        }
        i++;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  if (inBlockComment) {
    throw new Error('Unclosed block comment /* in JSONC configuration file.');
  }

  return stripTrailingCommas(out);
}

function stripTrailingCommas(input: string): string {
  let out = '';
  let i = 0;
  const len = input.length;
  let inString = false;

  while (i < len) {
    const ch = input[i];

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < len && /\s/.test(input[j])) {
        j++;
      }
      if (j < len && (input[j] === '}' || input[j] === ']')) {
        i++;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

export function parseJsonc<T = unknown>(content: string, sourceLabel = 'config'): T {
  const cleaned = stripJsonc(content);
  try {
    return JSON.parse(cleaned) as T;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse ${sourceLabel} (JSONC): ${message}`);
  }
}
