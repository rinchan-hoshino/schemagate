import type { JsonSchema, ParseResult } from '../types';

function isPlainObject(v: unknown): v is JsonSchema {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function sanitizeToolName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return cleaned || 'tool_schema';
}

export function parseJsonInput(input: string): ParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return { ok: false, error: `JSON parse error: ${msg}`, format: 'json' };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      error: 'Root JSON value must be an object (JSON Schema or tool definition).',
      format: 'json',
    };
  }

  // 1. OpenAI response_format wrapper: { type: "json_schema", json_schema: { name, strict, schema } }
  if (
    parsed.type === 'json_schema' &&
    isPlainObject(parsed.json_schema) &&
    isPlainObject(parsed.json_schema.schema)
  ) {
    const inner = parsed.json_schema;
    return {
      ok: true,
      data: {
        format: 'json',
        detectedWrapper: 'openai',
        name: typeof inner.name === 'string' && inner.name.trim() ? inner.name.trim() : 'structured_output',
        description:
          typeof inner.description === 'string'
            ? inner.description
            : typeof inner.schema.description === 'string'
              ? inner.schema.description
              : '',
        schema: inner.schema,
      },
    };
  }

  // 2. OpenAI function tool wrapper: { type: "function", function: { name, description, parameters } }
  if (
    parsed.type === 'function' &&
    isPlainObject(parsed.function) &&
    isPlainObject(parsed.function.parameters)
  ) {
    const fn = parsed.function;
    return {
      ok: true,
      data: {
        format: 'json',
        detectedWrapper: 'openai',
        name: typeof fn.name === 'string' && fn.name.trim() ? fn.name.trim() : 'tool_function',
        description: typeof fn.description === 'string' ? fn.description : '',
        schema: fn.parameters,
      },
    };
  }

  // 3. OpenAI json_schema inner object: { name, strict?, schema: {...} }
  if (typeof parsed.name === 'string' && isPlainObject(parsed.schema) && !('properties' in parsed)) {
    return {
      ok: true,
      data: {
        format: 'json',
        detectedWrapper: 'openai',
        name: parsed.name.trim() || 'structured_output',
        description:
          typeof parsed.description === 'string'
            ? parsed.description
            : typeof parsed.schema.description === 'string'
              ? parsed.schema.description
              : '',
        schema: parsed.schema,
      },
    };
  }

  // 4. Anthropic tool wrapper: { name, description?, input_schema: {...} }
  if (isPlainObject(parsed.input_schema)) {
    return {
      ok: true,
      data: {
        format: 'json',
        detectedWrapper: 'anthropic',
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : 'claude_tool',
        description: typeof parsed.description === 'string' ? parsed.description : '',
        schema: parsed.input_schema,
      },
    };
  }

  // 5. MCP tool wrapper: { name, description?, inputSchema: {...} }
  if (isPlainObject(parsed.inputSchema)) {
    return {
      ok: true,
      data: {
        format: 'json',
        detectedWrapper: 'mcp',
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : 'mcp_tool',
        description: typeof parsed.description === 'string' ? parsed.description : '',
        schema: parsed.inputSchema,
      },
    };
  }

  // 6. Raw JSON Schema
  const rawName =
    typeof parsed.title === 'string' && parsed.title.trim()
      ? sanitizeToolName(parsed.title)
      : 'tool_schema';
  const rawDesc = typeof parsed.description === 'string' ? parsed.description : '';

  return {
    ok: true,
    data: {
      format: 'json',
      detectedWrapper: 'raw',
      name: rawName,
      description: rawDesc,
      schema: parsed,
    },
  };
}
