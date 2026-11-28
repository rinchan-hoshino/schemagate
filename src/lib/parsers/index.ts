import type { FormatPreference, InputFormat, ParseResult } from '../types';
import { parseJsonInput } from './json';
import { parseZodInput } from './zod';
import { parsePydanticInput } from './pydantic';

export function detectFormat(input: string): InputFormat {
  const trimmed = input.trim();
  if (!trimmed) return 'json';

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return 'json';
  }

  if (/\bclass\s+[A-Za-z_][A-Za-z0-9_]*\s*\([^)]*(BaseModel|Enum)[^)]*\)\s*:/.test(trimmed)) {
    return 'pydantic';
  }

  if (/\bz\.(object|string|number|int|boolean|enum|array|union|record|literal)\s*\(/.test(trimmed)) {
    return 'zod';
  }

  return 'json';
}

export function parseInput(input: string, pref: FormatPreference = 'auto'): ParseResult {
  const format: InputFormat = pref === 'auto' ? detectFormat(input) : pref;
  if (!input.trim()) {
    return { ok: false, error: 'Paste a JSON Schema, MCP tool JSON, Zod schema, or Pydantic v2 model.', format };
  }
  switch (format) {
    case 'json':
      return parseJsonInput(input);
    case 'zod':
      return parseZodInput(input);
    case 'pydantic':
      return parsePydanticInput(input);
  }
}

export { parseJsonInput, parseZodInput, parsePydanticInput };
