import type { Diagnostic, GeminiMode, JsonSchema, TargetResult } from '../types';
import {
  appendDescriptionNote,
  computeStatus,
  deepClone,
  isPlainObject,
  joinPath,
  resolveAndInlineRefs,
} from './utils';

const LEGACY_ALLOWED_FORMATS = new Set(['enum', 'date-time']);
const LEGACY_STRIP_SILENT = ['$schema', '$defs', 'definitions', 'default'] as const;
const LEGACY_STRIP_WITH_NOTE = ['minLength', 'maxLength', 'uniqueItems'] as const;
const MODERN_UNENFORCED = ['minLength', 'maxLength', 'uniqueItems'] as const;

export function transpileGemini(
  rawSchema: JsonSchema,
  mode: GeminiMode = 'responseSchema'
): TargetResult {
  const issues: Diagnostic[] = [];

  if (mode === 'responseJsonSchema') {
    const schema = deepClone(rawSchema);

    const warnWalk = (node: JsonSchema, path: string): void => {
      for (const kw of MODERN_UNENFORCED) {
        if (kw in node) {
          issues.push({
            severity: 'warn',
            path,
            code: `GEMINI_MODERN_UNENFORCED_${kw.toUpperCase()}`,
            message: `Gemini responseJsonSchema accepts "${kw}" without error, but does not enforce it during decoding.`,
          });
        }
      }
      if (isPlainObject(node.properties)) {
        for (const [k, v] of Object.entries(node.properties)) {
          if (isPlainObject(v)) warnWalk(v, joinPath(path, k));
        }
      }
      if (isPlainObject(node.items)) {
        warnWalk(node.items, joinPath(path, 'items'));
      }
      for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
        if (Array.isArray(node[key])) {
          node[key].forEach((b, idx) => {
            if (isPlainObject(b)) warnWalk(b, joinPath(path, `${key}[${idx}]`));
          });
        }
      }
      for (const dk of ['$defs', 'definitions'] as const) {
        if (isPlainObject(node[dk])) {
          for (const [k, v] of Object.entries(node[dk] as Record<string, unknown>)) {
            if (isPlainObject(v)) warnWalk(v, `${path}.${dk}.${k}`);
          }
        }
      }
    };

    warnWalk(schema, '$');

    return {
      target: 'gemini',
      label: 'Gemini responseJsonSchema',
      shortLabel: 'Gemini',
      status: computeStatus(issues),
      issues,
      outputJson: {
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: schema,
        },
      },
    };
  }

  // Legacy responseSchema (OpenAPI 3.0 subset)
  const inlined = resolveAndInlineRefs(rawSchema);

  if (inlined.inlinedCount > 0) {
    issues.push({
      severity: 'error',
      path: '$',
      code: 'GEMINI_REF_INLINED',
      message: `Gemini legacy responseSchema rejects $ref / $defs (HTTP 400 INVALID_ARGUMENT).`,
      fixApplied: `Resolved and inlined ${inlined.inlinedCount} non-cyclic $ref reference${inlined.inlinedCount === 1 ? '' : 's'}.`,
    });
  }

  for (const cycle of inlined.cycles) {
    issues.push({
      severity: 'error',
      path: '$',
      code: 'GEMINI_CYCLIC_REF_BLOCKED',
      message: `Cyclic $ref detected (${cycle}). Gemini legacy responseSchema cannot compile recursive graphs and returns 400 INVALID_ARGUMENT. Switch to responseJsonSchema (Modern) with nullable recursion.`,
    });
  }

  for (const unres of inlined.unresolved) {
    issues.push({
      severity: 'error',
      path: '$',
      code: 'GEMINI_UNRESOLVED_REF',
      message: `Unresolved $ref (${unres}) cannot be inlined for Gemini responseSchema.`,
    });
  }

  const visitLegacy = (node: JsonSchema, path: string): JsonSchema => {
    const cur = node;

    // Strip $schema, $defs, definitions, default
    for (const kw of LEGACY_STRIP_SILENT) {
      if (kw in cur) {
        delete cur[kw];
        issues.push({
          severity: 'warn',
          path,
          code: `GEMINI_STRIP_${kw.replace('$', '').toUpperCase()}`,
          message: `Gemini legacy responseSchema rejects "${kw}".`,
          fixApplied: `Removed "${kw}".`,
        });
      }
    }

    // Strip additionalProperties
    if ('additionalProperties' in cur) {
      delete cur.additionalProperties;
      issues.push({
        severity: 'error',
        path,
        code: 'GEMINI_STRIP_ADDITIONAL_PROPERTIES',
        message: 'Gemini legacy responseSchema rejects "additionalProperties" with 400 INVALID_ARGUMENT.',
        fixApplied: 'Removed "additionalProperties".',
      });
    }

    // Strip minLength, maxLength, uniqueItems with description note
    for (const kw of LEGACY_STRIP_WITH_NOTE) {
      if (kw in cur) {
        const val = cur[kw];
        delete cur[kw];
        const note = `(${kw}: ${JSON.stringify(val)})`;
        appendDescriptionNote(cur, note);
        issues.push({
          severity: 'warn',
          path,
          code: `GEMINI_STRIP_${kw.toUpperCase()}`,
          message: `Gemini legacy responseSchema does not support "${kw}".`,
          fixApplied: `Removed "${kw}" and appended ${note} to description.`,
        });
      }
    }

    // Convert type: ["string", "null"] -> { type: "string", nullable: true }
    if (Array.isArray(cur.type)) {
      const types = cur.type.filter((t): t is string => typeof t === 'string');
      const hasNull = types.includes('null');
      const nonNull = types.filter((t) => t !== 'null');
      if (nonNull.length === 1) {
        cur.type = nonNull[0];
        if (hasNull) cur.nullable = true;
        issues.push({
          severity: 'error',
          path,
          code: 'GEMINI_TYPE_ARRAY_TO_NULLABLE',
          message: `Gemini legacy responseSchema rejects JSON Schema type arrays (${JSON.stringify(types)}).`,
          fixApplied: `Converted to type: "${nonNull[0]}"${hasNull ? ', nullable: true' : ''}.`,
        });
      } else if (nonNull.length > 1) {
        delete cur.type;
        cur.anyOf = nonNull.map((t) => ({ type: t }));
        if (hasNull) cur.nullable = true;
        issues.push({
          severity: 'error',
          path,
          code: 'GEMINI_TYPE_ARRAY_TO_ANYOF',
          message: `Gemini legacy responseSchema rejects multi-type arrays (${JSON.stringify(types)}).`,
          fixApplied: 'Converted to anyOf with nullable flag.',
        });
      }
    }

    // Simplify anyOf: [T, { type: "null" }] -> { ...T, nullable: true }
    if (Array.isArray(cur.anyOf) && cur.anyOf.length === 2) {
      const nullIdx = cur.anyOf.findIndex((b) => isPlainObject(b) && b.type === 'null');
      if (nullIdx !== -1) {
        const other = cur.anyOf[1 - nullIdx];
        if (isPlainObject(other) && !('$ref' in other)) {
          const merged: JsonSchema = { ...other, nullable: true };
          if (typeof cur.description === 'string' && !merged.description) {
            merged.description = cur.description;
          }
          issues.push({
            severity: 'warn',
            path,
            code: 'GEMINI_ANYOF_NULL_TO_NULLABLE',
            message: 'Simplified nullable anyOf union to OpenAPI 3.0 nullable: true for Gemini responseSchema.',
            fixApplied: 'Collapsed anyOf [T, null] into nullable: true.',
          });
          return visitLegacy(merged, path);
        }
      }
    }

    // String format whitelist (only enum, date-time)
    if (typeof cur.format === 'string' && !LEGACY_ALLOWED_FORMATS.has(cur.format)) {
      const badFmt = cur.format;
      delete cur.format;
      appendDescriptionNote(cur, `(format: ${badFmt})`);
      issues.push({
        severity: 'error',
        path,
        code: 'GEMINI_UNSUPPORTED_FORMAT',
        message: `Gemini legacy responseSchema only allows string formats "enum" and "date-time" (got "${badFmt}").`,
        fixApplied: `Stripped format "${badFmt}" and preserved hint in description.`,
      });
    }

    // Empty string in enum
    if (Array.isArray(cur.enum) && cur.enum.includes('')) {
      const filtered = cur.enum.filter((v) => v !== '');
      if (filtered.length > 0) {
        cur.enum = filtered;
        issues.push({
          severity: 'error',
          path,
          code: 'GEMINI_EMPTY_ENUM_VALUE',
          message: 'Gemini rejects empty string ("") inside enum lists with 400 INVALID_ARGUMENT.',
          fixApplied: 'Removed empty string "" from enum.',
        });
      } else {
        issues.push({
          severity: 'error',
          path,
          code: 'GEMINI_EMPTY_ENUM_ONLY',
          message: 'Enum only contains empty string "", which Gemini rejects with 400 INVALID_ARGUMENT.',
        });
      }
    }

    // Recurse properties, items, anyOf, oneOf
    if (isPlainObject(cur.properties)) {
      const props = cur.properties as Record<string, unknown>;
      for (const [k, v] of Object.entries(props)) {
        if (isPlainObject(v)) {
          props[k] = visitLegacy(v, joinPath(path, k));
        }
      }
    }
    if (isPlainObject(cur.items)) {
      cur.items = visitLegacy(cur.items, joinPath(path, 'items'));
    }
    if (Array.isArray(cur.oneOf)) {
      cur.anyOf = cur.oneOf;
      delete cur.oneOf;
      issues.push({
        severity: 'warn',
        path,
        code: 'GEMINI_ONEOF_TO_ANYOF',
        message: 'Converted "oneOf" to "anyOf" for Gemini compatibility.',
        fixApplied: 'Renamed "oneOf" to "anyOf".',
      });
    }
    if (Array.isArray(cur.anyOf)) {
      cur.anyOf = cur.anyOf.map((b, idx) =>
        isPlainObject(b) ? visitLegacy(b, joinPath(path, `anyOf[${idx}]`)) : b
      );
    }

    return cur;
  };

  const transpiled = visitLegacy(inlined.schema, '$');

  return {
    target: 'gemini',
    label: 'Gemini responseSchema',
    shortLabel: 'Gemini',
    status: computeStatus(issues),
    issues,
    outputJson: {
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: transpiled,
      },
    },
  };
}
