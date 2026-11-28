import type { Diagnostic, JsonSchema, TargetResult } from '../types';
import {
  appendDescriptionNote,
  computeStatus,
  deepClone,
  isPlainObject,
  joinPath,
} from './utils';

const RELOCATE_KEYWORDS = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
] as const;

export function transpileAnthropic(
  rawSchema: JsonSchema,
  toolName: string,
  toolDescription: string
): TargetResult {
  const schema = deepClone(rawSchema);
  const issues: Diagnostic[] = [];

  if ('$schema' in schema) {
    delete schema.$schema;
  }

  const rootIsObject =
    schema.type === 'object' ||
    (schema.type === undefined && isPlainObject(schema.properties));

  if (!rootIsObject) {
    issues.push({
      severity: 'error',
      path: '$',
      code: 'CLAUDE_ROOT_NOT_OBJECT',
      message:
        'Anthropic Claude strict tool_use requires root input_schema.type to be "object".',
    });
  } else if (schema.type !== 'object') {
    schema.type = 'object';
    issues.push({
      severity: 'error',
      path: '$',
      code: 'CLAUDE_ROOT_MISSING_TYPE',
      message: 'Root input_schema was missing explicit type: "object".',
      fixApplied: 'Set root type: "object".',
    });
  }

  const visit = (node: JsonSchema, path: string): JsonSchema => {
    const cur = node;

    // Convert oneOf -> anyOf
    if (Array.isArray(cur.oneOf)) {
      cur.anyOf = cur.oneOf;
      delete cur.oneOf;
      issues.push({
        severity: 'error',
        path,
        code: 'CLAUDE_ONEOF_TO_ANYOF',
        message: 'Claude strict grammar prefers "anyOf" instead of "oneOf".',
        fixApplied: 'Converted "oneOf" to "anyOf".',
      });
    }

    // Ensure anyOf does not coexist on the same node with type/properties
    if (Array.isArray(cur.anyOf) && ('type' in cur || 'properties' in cur)) {
      delete cur.type;
      delete cur.properties;
      delete cur.required;
      delete cur.additionalProperties;
      issues.push({
        severity: 'error',
        path,
        code: 'CLAUDE_ANYOF_SIBLING_TYPE',
        message: 'Claude strict grammar disallows combining "anyOf" with sibling "type" or "properties".',
        fixApplied: 'Removed sibling type/properties on the anyOf node.',
      });
    }

    // Relocate unsupported numeric/string constraint keywords to description
    for (const kw of RELOCATE_KEYWORDS) {
      if (kw in cur) {
        const val = cur[kw];
        delete cur[kw];
        const note = `(${kw}: ${JSON.stringify(val)})`;
        if (!('$ref' in cur)) {
          appendDescriptionNote(cur, note);
        }
        issues.push({
          severity: 'warn',
          path,
          code: `CLAUDE_RELOCATE_${kw.toUpperCase()}`,
          message: `Constraint "${kw}" is not enforced by Claude strict grammar.`,
          fixApplied: `Relocated ${note} into description (matching Anthropic SDK behavior).`,
        });
      }
    }

    // Relocate minItems > 1
    if (typeof cur.minItems === 'number' && cur.minItems > 1) {
      const val = cur.minItems;
      delete cur.minItems;
      const note = `(minItems: ${val})`;
      appendDescriptionNote(cur, note);
      issues.push({
        severity: 'warn',
        path,
        code: 'CLAUDE_RELOCATE_MINITEMS',
        message: `Claude strict grammar only supports minItems of 0 or 1 (got ${val}).`,
        fixApplied: `Relocated ${note} into description.`,
      });
    }

    // Enforce additionalProperties: false on every object
    const isObj = cur.type === 'object' || isPlainObject(cur.properties);
    if (isObj && !Array.isArray(cur.anyOf)) {
      if (cur.type !== 'object') {
        cur.type = 'object';
      }
      if (cur.additionalProperties !== false) {
        const prev = cur.additionalProperties;
        cur.additionalProperties = false;
        if (isPlainObject(prev)) {
          appendDescriptionNote(cur, '(dynamic map additionalProperties closed for strict mode)');
        }
        issues.push({
          severity: 'error',
          path,
          code: 'CLAUDE_ADDITIONAL_PROPERTIES',
          message: 'Claude strict: true requires additionalProperties: false on every object.',
          fixApplied: 'Set additionalProperties: false.',
        });
      }
      if (!isPlainObject(cur.properties)) {
        cur.properties = {};
      }
      const props = cur.properties as Record<string, unknown>;
      for (const [k, v] of Object.entries(props)) {
        if (isPlainObject(v)) {
          props[k] = visit(v, joinPath(path, k));
        }
      }
    }

    if (isPlainObject(cur.items)) {
      cur.items = visit(cur.items, joinPath(path, 'items'));
    }

    if (Array.isArray(cur.anyOf)) {
      cur.anyOf = cur.anyOf.map((branch, idx) =>
        isPlainObject(branch) ? visit(branch, joinPath(path, `anyOf[${idx}]`)) : branch
      );
    }

    for (const defKey of ['$defs', 'definitions'] as const) {
      if (isPlainObject(cur[defKey])) {
        const defsObj = cur[defKey] as Record<string, unknown>;
        for (const [dk, dv] of Object.entries(defsObj)) {
          if (isPlainObject(dv)) {
            defsObj[dk] = visit(dv, `${path}.${defKey}.${dk}`);
          }
        }
      }
    }

    return cur;
  };

  const transpiled = visit(schema, '$');

  const outputJson: JsonSchema = {
    name: toolName || 'claude_tool',
    description: toolDescription || 'Tool description',
    strict: true,
    input_schema: transpiled,
  };

  return {
    target: 'anthropic',
    label: 'Claude Strict',
    shortLabel: 'Claude',
    status: computeStatus(issues),
    issues,
    outputJson,
  };
}
