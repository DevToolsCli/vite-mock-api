import type { LogMode, MockLogger, ResponseSource } from './types.js';

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const CYAN = '\x1b[36m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const MAGENTA = '\x1b[35m';
const BLUE = '\x1b[34m';

function colorize(text: string, code: string, enabled: boolean): string {
  return enabled ? `${code}${text}${RESET}` : text;
}

function statusColor(status: number): string {
  if (status >= 500) return RED;
  if (status >= 400) return YELLOW;
  if (status >= 300) return CYAN;
  return GREEN;
}

function methodColor(method: string): string {
  switch (method) {
    case 'GET':
      return CYAN;
    case 'POST':
      return GREEN;
    case 'PUT':
    case 'PATCH':
      return YELLOW;
    case 'DELETE':
      return RED;
    default:
      return BLUE;
  }
}

export interface RequestLogInfo {
  method: string;
  path: string;
  status: number;
  durationMs: number;
  source: ResponseSource;
  cookiesSet: string[];
}

export function formatRequestLog(
  info: RequestLogInfo,
  options: { mode: LogMode; colors: boolean }
): string | null {
  if (options.mode === false) return null;

  const { colors } = options;
  const tag = colorize('[vite-mock-api]', MAGENTA, colors);
  const method = colorize(info.method.padEnd(6), methodColor(info.method), colors);
  const status = colorize(String(info.status), statusColor(info.status), colors);

  if (options.mode === 'minimal') {
    return `${tag} ${method} ${info.path} -> ${status}`;
  }

  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const time = colorize(`${hh}:${mm}:${ss}`, DIM, colors);
  const meta = colorize(`(${info.source}, ${info.durationMs}ms)`, DIM, colors);
  const cookieBadge =
    info.cookiesSet.length > 0
      ? ` ${colorize(`[Set-Cookie: ${info.cookiesSet.join(', ')}]`, BLUE, colors)}`
      : '';

  return `${tag} ${time} ${method} ${info.path} -> ${status} ${meta}${cookieBadge}`;
}

export function createConsoleLogger(base?: Partial<MockLogger>): MockLogger {
  return {
    info: base?.info ?? ((msg: string) => console.log(msg)),
    warn: base?.warn ?? ((msg: string) => console.warn(msg)),
    error: base?.error ?? ((msg: string) => console.error(msg)),
  };
}
