import type { Diagnostic, JsonSchema, OpenAIWrapperMode, TargetResult } from '../types';
import {
  appendDescriptionNote,
  computeStatus,
  deepClone,
  isAlreadyNullable,
  isPlainObject,
  joinPath,
  makeNullable,
  mergeAllOfObjects,
} from './utils';

const UNSUPPORTED_KEYWORDS = [
  'minLength',
  'maxLength',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'patternProperties',
] as const;

export function transpileOpenAI(
  rawSchema: JsonSchema,
  toolName: string,
  toolDescription: string,
  mode: OpenAIWrapperMode = 'wrapped'
): TargetResult {
  const schema = deepClone(rawSchema);
  const issues: Diagnostic[] = [];

  // Strip $schema meta-keyword cleanly if present
  if ('$schema' in schema) {
    delete schema.$schema;
  }

  // Root must be type: "object"
  const rootIsObject =
    schema.type === 'object' ||
    (schema.type === undefined && isPlainObject(schema.properties));

  if (!rootIsObject) {
    issues.push({
      severity: 'error',
      path: '$',
      code: 'OPENAI_ROOT_NOT_OBJECT',
      message:
        'OpenAI Structured Outputs (strict: true) requires root type to be "object" (root anyOf or primitives return HTTP 400). Wrap the root schema inside an object property.',
    });
  } else if (schema.type !== 'object') {
    schema.type = 'object';
    issues.push({
      severity: 'error',
      path: '$',
      code: 'OPENAI_ROOT_MISSING_TYPE',
      message: 'Root object schema was missing explicit type: "object".',
      fixApplied: 'Set root type: "object".',
    });
  }

  const visit = (node: JsonSchema, path: string): JsonSchema => {
    let cur = node;

    // Merge allOf object branches if possible
    if (Array.isArray(cur.allOf)) {
      const merged = mergeAllOfObjects(cur);
      if (merged.merged) {
        cur = merged.result;
        issues.push({
          severity: 'warn',
          path,
          code: 'OPENAI_ALLOF_MERGED',
          message: 'OpenAI strict mode does not support multi-branch allOf object composition.',
          fixApplied: 'Merged allOf object properties and required keys into a single object.',
        });
      } else if (cur.allOf.length === 1 && isPlainObject(cur.allOf[0])) {
        const single = deepClone(cur.allOf[0]);
        const desc = typeof cur.description === 'string' ? cur.description : undefined;
        cur = single;
        if (desc && !('$ref' in cur)) cur.description = desc;
        issues.push({
          severity: 'warn',
          path,
          code: 'OPENAI_ALLOF_UNWRAPPED',
          message: 'Unwrapped single-element allOf container for OpenAI strict compatibility.',
          fixApplied: 'Replaced single-branch allOf with inner schema.',
        });
      }
    }

    // Convert oneOf -> anyOf
    if (Array.isArray(cur.oneOf)) {
      cur.anyOf = cur.oneOf;
      delete cur.oneOf;
      issues.push({
        severity: 'error',
        path,
        code: 'OPENAI_ONEOF_TO_ANYOF',
        message: 'OpenAI strict mode rejects "oneOf"; only "anyOf" is supported.',
        fixApplied: 'Converted "oneOf" to "anyOf".',
      });
    }

    // Strip unsupported keywords and preserve notes in description
    for (const kw of UNSUPPORTED_KEYWORDS) {
      if (kw in cur) {
        const val = cur[kw];
        delete cur[kw];
        const note = kw === 'patternProperties' ? '(patternProperties removed)' : `(${kw}: ${JSON.stringify(val)})`;
        if (!('$ref' in cur)) {
          appendDescriptionNote(cur, note);
        }
        issues.push({
          severity: 'warn',
          path,
          code: `OPENAI_STRIP_${kw.toUpperCase()}`,
          message: `Keyword "${kw}" is unsupported in OpenAI strict mode.`,
          fixApplied: `Removed "${kw}" and recorded ${note} in description.`,
        });
      }
    }

    // OpenAI strict mode forbids sibling keywords alongside $ref
    if (typeof cur.$ref === 'string') {
      const siblingKeys = Object.keys(cur).filter((k) => k !== '$ref');
      if (siblingKeys.length > 0) {
        for (const sk of siblingKeys) {
          delete cur[sk];
        }
        issues.push({
          severity: 'warn',
          path,
          code: 'OPENAI_REF_SIBLINGS',
          message: `OpenAI strict mode disallows sibling keywords (${siblingKeys.join(', ')}) alongside $ref.`,
          fixApplied: `Removed sibling keys alongside $ref.`,
        });
      }
      return cur;
    }

    // Object rules: additionalProperties: false + all properties in required (optional -> nullable)
    const isObj = cur.type === 'object' || isPlainObject(cur.properties);
    if (isObj) {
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
          code: 'OPENAI_ADDITIONAL_PROPERTIES',
          message: 'OpenAI strict: true requires additionalProperties: false on every object.',
          fixApplied: 'Set additionalProperties: false.',
        });
      }

      const props = isPlainObject(cur.properties) ? (cur.properties as Record<string, JsonSchema>) : {};
      if (!isPlainObject(cur.properties)) {
        cur.properties = {};
      }
      const existingReq = new Set<string>(
        Array.isArray(cur.required)
          ? (cur.required.filter((r): r is string => typeof r === 'string'))
          : []
      );

      const propKeys = Object.keys(props);
      const addedRequired: string[] = [];

      for (const key of propKeys) {
        const propPath = joinPath(path, key);
        let propSchema = isPlainObject(props[key]) ? visit(props[key], propPath) : props[key];

        if (!existingReq.has(key)) {
          addedRequired.push(key);
          if (isPlainObject(propSchema) && !isAlreadyNullable(propSchema)) {
            propSchema = makeNullable(propSchema);
          }
        }
        props[key] = propSchema;
      }

      if (addedRequired.length > 0) {
        cur.required = propKeys;
        issues.push({
          severity: 'error',
          path,
          code: 'OPENAI_ALL_REQUIRED',
          message: `OpenAI strict: true requires all properties in "required". Missing: ${addedRequired.join(', ')}.`,
          fixApplied: `Added ${addedRequired.join(', ')} to required and converted them to nullable.`,
        });
      } else if (propKeys.length === 0 && !Array.isArray(cur.required)) {
        cur.required = [];
      }
    }

    // Recurse into array items
    if (isPlainObject(cur.items)) {
      cur.items = visit(cur.items, joinPath(path, 'items'));
    }

    // Recurse into anyOf
    if (Array.isArray(cur.anyOf)) {
      cur.anyOf = cur.anyOf.map((branch, idx) =>
        isPlainObject(branch) ? visit(branch, joinPath(path, `anyOf[${idx}]`)) : branch
      );
    }

    // Recurse into $defs and definitions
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

  const outputJson: JsonSchema =
    mode === 'bare'
      ? transpiled
      : {
          type: 'json_schema',
          json_schema: {
            name: toolName || 'structured_output',
            ...(toolDescription ? { description: toolDescription } : {}),
            strict: true,
            schema: transpiled,
          },
        };

  return {
    target: 'openai',
    label: 'OpenAI Strict',
    shortLabel: 'OpenAI',
    status: computeStatus(issues),
    issues,
    outputJson,
  };
}
