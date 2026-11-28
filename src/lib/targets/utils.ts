import type { Diagnostic, JsonSchema, TargetStatus } from '../types';

export function isPlainObject(v: unknown): v is JsonSchema {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

export function appendDescriptionNote(node: JsonSchema, note: string): void {
  const existing = typeof node.description === 'string' ? node.description.trim() : '';
  if (existing.includes(note)) return;
  node.description = existing ? `${existing} ${note}` : note;
}

export function joinPath(base: string, seg: string): string {
  if (!base || base === '$') return seg.startsWith('[') ? `$${seg}` : `$.${seg}`;
  return seg.startsWith('[') ? `${base}${seg}` : `${base}.${seg}`;
}

export function computeStatus(issues: Diagnostic[]): TargetStatus {
  if (issues.some((i) => i.severity === 'error' && !i.fixApplied)) {
    return 'blocked';
  }
  if (issues.some((i) => Boolean(i.fixApplied))) {
    return 'auto-fixed';
  }
  return 'ready';
}

export function isAlreadyNullable(node: JsonSchema): boolean {
  if (node.nullable === true) return true;
  if (node.type === 'null') return true;
  if (Array.isArray(node.type) && node.type.includes('null')) return true;
  if (
    Array.isArray(node.anyOf) &&
    node.anyOf.some((b) => isPlainObject(b) && b.type === 'null')
  ) {
    return true;
  }
  if (
    Array.isArray(node.oneOf) &&
    node.oneOf.some((b) => isPlainObject(b) && b.type === 'null')
  ) {
    return true;
  }
  return false;
}

export function makeNullable(node: JsonSchema): JsonSchema {
  if (isAlreadyNullable(node)) return node;
  if (
    typeof node.type === 'string' &&
    !('$ref' in node) &&
    !('anyOf' in node) &&
    !('oneOf' in node)
  ) {
    return { ...node, type: [node.type, 'null'] };
  }
  return { anyOf: [node, { type: 'null' }] };
}

export function mergeAllOfObjects(node: JsonSchema): { merged: boolean; result: JsonSchema } {
  if (!Array.isArray(node.allOf) || node.allOf.length === 0) {
    return { merged: false, result: node };
  }
  const branches = node.allOf;
  if (!branches.every((b) => isPlainObject(b) && !('$ref' in b))) {
    return { merged: false, result: node };
  }
  const allObjects = branches.every(
    (b) => isPlainObject(b) && (b.type === 'object' || isPlainObject(b.properties))
  );
  if (!allObjects) {
    return { merged: false, result: node };
  }

  const out: JsonSchema = { ...node };
  delete out.allOf;
  out.type = 'object';
  const mergedProps: Record<string, unknown> = isPlainObject(out.properties)
    ? { ...(out.properties as Record<string, unknown>) }
    : {};
  const mergedReq = new Set<string>(
    Array.isArray(out.required) ? (out.required as string[]) : []
  );

  for (const b of branches as JsonSchema[]) {
    if (isPlainObject(b.properties)) {
      Object.assign(mergedProps, b.properties);
    }
    if (Array.isArray(b.required)) {
      for (const r of b.required) {
        if (typeof r === 'string') mergedReq.add(r);
      }
    }
    if (typeof b.description === 'string' && !out.description) {
      out.description = b.description;
    }
  }

  out.properties = mergedProps;
  if (mergedReq.size > 0) {
    out.required = Array.from(mergedReq);
  }
  return { merged: true, result: out };
}

export interface InlineRefsResult {
  schema: JsonSchema;
  inlinedCount: number;
  cycles: string[];
  unresolved: string[];
}

export function resolveAndInlineRefs(root: JsonSchema): InlineRefsResult {
  const defs: Record<string, JsonSchema> = {};
  if (isPlainObject(root.$defs)) {
    for (const [k, v] of Object.entries(root.$defs)) {
      if (isPlainObject(v)) defs[`#/$defs/${k}`] = v;
    }
  }
  if (isPlainObject(root.definitions)) {
    for (const [k, v] of Object.entries(root.definitions)) {
      if (isPlainObject(v)) defs[`#/definitions/${k}`] = v;
    }
  }

  let inlinedCount = 0;
  const cycles: string[] = [];
  const unresolved: string[] = [];

  const walk = (node: unknown, path: string, activeRefs: string[]): unknown => {
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${path}[${idx}]`, activeRefs));
    }
    if (!isPlainObject(node)) {
      return node;
    }

    if (typeof node.$ref === 'string') {
      const ref = node.$ref;
      if (ref === '#') {
        const cycleStr = [...activeRefs, path, '# (root)'].join(' -> ');
        if (!cycles.includes(cycleStr)) cycles.push(cycleStr);
        return deepClone(node);
      }
      if (activeRefs.includes(ref)) {
        const idx = activeRefs.indexOf(ref);
        const cycleStr = [...activeRefs.slice(idx), path, ref].join(' -> ');
        if (!cycles.includes(cycleStr)) cycles.push(cycleStr);
        return deepClone(node);
      }
      const target = defs[ref];
      if (!target) {
        if (!unresolved.includes(`${path}: ${ref}`)) {
          unresolved.push(`${path}: ${ref}`);
        }
        return deepClone(node);
      }

      inlinedCount++;
      const inlined = walk(deepClone(target), path, [...activeRefs, ref]) as JsonSchema;
      // Preserve sibling description/default if any
      const siblings: JsonSchema = {};
      for (const [k, v] of Object.entries(node)) {
        if (k !== '$ref') siblings[k] = v;
      }
      return { ...inlined, ...siblings };
    }

    const out: JsonSchema = {};
    for (const [k, v] of Object.entries(node)) {
      if ((k === '$defs' || k === 'definitions') && path === '$') {
        continue;
      }
      if (k === 'properties' && isPlainObject(v)) {
        const nextProps: JsonSchema = {};
        for (const [pk, pv] of Object.entries(v)) {
          nextProps[pk] = walk(pv, joinPath(path, pk), activeRefs);
        }
        out[k] = nextProps;
      } else if (k === 'items') {
        out[k] = walk(v, joinPath(path, 'items'), activeRefs);
      } else if (k === 'anyOf' || k === 'oneOf' || k === 'allOf') {
        out[k] = walk(v, joinPath(path, k), activeRefs);
      } else if (k === 'additionalProperties' && isPlainObject(v)) {
        out[k] = walk(v, joinPath(path, 'additionalProperties'), activeRefs);
      } else {
        out[k] = deepClone(v);
      }
    }
    return out;
  };

  const result = walk(root, '$', []) as JsonSchema;
  return { schema: result, inlinedCount, cycles, unresolved };
}
