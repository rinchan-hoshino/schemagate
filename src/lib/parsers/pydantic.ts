import type { JsonSchema, ParseResult } from '../types';
import { sanitizeToolName } from './json';

interface ParsedClass {
  name: string;
  kind: 'model' | 'enum';
  description: string;
  enumValues: (string | number)[];
  fields: Array<{
    name: string;
    typeExpr: string;
    defaultExpr: string | null;
  }>;
}

function splitTopLevel(expr: string, sep: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let quote: string | null = null;
  let start = 0;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;

    if (
      depthParen === 0 &&
      depthBracket === 0 &&
      depthBrace === 0 &&
      expr.slice(i, i + sep.length) === sep
    ) {
      parts.push(expr.slice(start, i).trim());
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  const tail = expr.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function findTopLevelChar(expr: string, target: string): number {
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let quote: string | null = null;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;
    else if (
      depthParen === 0 &&
      depthBracket === 0 &&
      depthBrace === 0 &&
      ch === target
    ) {
      return i;
    }
  }
  return -1;
}

function stripInlineComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function parsePyLiteral(raw: string): unknown {
  const s = raw.trim();
  if (s === 'None') return null;
  if (s === 'True') return true;
  if (s === 'False') return false;
  if (s === '...') return undefined;
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    return Number(s);
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ',').map(parsePyLiteral);
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return {};
    const out: Record<string, unknown> = {};
    for (const entry of splitTopLevel(inner, ',')) {
      const idx = findTopLevelChar(entry, ':');
      if (idx > -1) {
        const k = String(parsePyLiteral(entry.slice(0, idx)));
        out[k] = parsePyLiteral(entry.slice(idx + 1));
      }
    }
    return out;
  }
  return s;
}

function parseFieldCall(expr: string): {
  hasDefault: boolean;
  defaultVal?: unknown;
  constraints: JsonSchema;
  alias?: string;
} {
  const trimmed = expr.trim();
  const match = trimmed.match(/^Field\(([\s\S]*)\)$/);
  if (!match) {
    const val = parsePyLiteral(trimmed);
    return {
      hasDefault: val !== undefined,
      defaultVal: val,
      constraints: {},
    };
  }

  const inner = match[1].trim();
  const args = splitTopLevel(inner, ',');
  let hasDefault = false;
  let defaultVal: unknown = undefined;
  let alias: string | undefined;
  const constraints: JsonSchema = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;
    const eqIdx = findTopLevelChar(arg, '=');
    if (eqIdx === -1) {
      // Positional default argument
      if (i === 0 && arg !== '...') {
        hasDefault = true;
        defaultVal = parsePyLiteral(arg);
      }
      continue;
    }
    const key = arg.slice(0, eqIdx).trim();
    const valRaw = arg.slice(eqIdx + 1).trim();
    const val = parsePyLiteral(valRaw);

    switch (key) {
      case 'default':
        if (valRaw !== '...') {
          hasDefault = true;
          defaultVal = val;
        }
        break;
      case 'default_factory':
        hasDefault = true;
        break;
      case 'description':
        if (typeof val === 'string') constraints.description = val;
        break;
      case 'ge':
        if (typeof val === 'number') constraints.minimum = val;
        break;
      case 'le':
        if (typeof val === 'number') constraints.maximum = val;
        break;
      case 'gt':
        if (typeof val === 'number') constraints.exclusiveMinimum = val;
        break;
      case 'lt':
        if (typeof val === 'number') constraints.exclusiveMaximum = val;
        break;
      case 'multiple_of':
        if (typeof val === 'number') constraints.multipleOf = val;
        break;
      case 'min_length':
        if (typeof val === 'number') constraints.minLength = val;
        break;
      case 'max_length':
        if (typeof val === 'number') constraints.maxLength = val;
        break;
      case 'min_items':
        if (typeof val === 'number') constraints.minItems = val;
        break;
      case 'max_items':
        if (typeof val === 'number') constraints.maxItems = val;
        break;
      case 'pattern':
      case 'regex':
        if (typeof val === 'string') constraints.pattern = val;
        break;
      case 'alias':
        if (typeof val === 'string') alias = val;
        break;
      default:
        break;
    }
  }

  return { hasDefault, defaultVal, constraints, alias };
}

function countDelims(s: string): number {
  let balance = 0;
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') balance++;
    else if (ch === ')' || ch === ']' || ch === '}') balance--;
  }
  return balance;
}

function parseClasses(input: string): ParsedClass[] {
  const rawLines = input.replace(/\r\n/g, '\n').split('\n');
  const classes: ParsedClass[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i];
    const classMatch = line.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]+)\)\s*:/);
    if (!classMatch) {
      i++;
      continue;
    }

    const name = classMatch[1];
    const bases = classMatch[2].split(',').map((b) => b.trim());
    const isEnum = bases.some((b) => b === 'Enum' || b.endsWith('.Enum') || b === 'StrEnum' || b === 'IntEnum');
    const isModel = bases.some((b) => b === 'BaseModel' || b.endsWith('.BaseModel'));

    if (!isEnum && !isModel) {
      i++;
      continue;
    }

    const parsed: ParsedClass = {
      name,
      kind: isEnum ? 'enum' : 'model',
      description: '',
      enumValues: [],
      fields: [],
    };

    i++;
    let inMethod = false;
    let methodIndent = 0;

    while (i < rawLines.length) {
      const cur = rawLines[i];
      if (/^\s*$/.test(cur) || /^\s*#/.test(cur)) {
        i++;
        continue;
      }

      const indent = cur.match(/^(\s*)/)?.[1].length ?? 0;
      if (indent === 0) {
        // Reached next top-level statement
        break;
      }

      const trimmed = cur.trim();

      if (inMethod) {
        if (indent > methodIndent) {
          i++;
          continue;
        }
        inMethod = false;
      }

      // Skip decorators and methods
      if (trimmed.startsWith('@') || trimmed.startsWith('def ') || trimmed.startsWith('async def ')) {
        inMethod = true;
        methodIndent = indent;
        i++;
        continue;
      }

      // Class docstring
      if ((trimmed.startsWith('"""') || trimmed.startsWith("'''")) && !parsed.description && parsed.fields.length === 0) {
        const delim = trimmed.slice(0, 3);
        if (trimmed.length >= 6 && trimmed.endsWith(delim)) {
          parsed.description = trimmed.slice(3, -3).trim();
          i++;
          continue;
        }
        const docLines = [trimmed.slice(3)];
        i++;
        while (i < rawLines.length) {
          const dl = rawLines[i];
          const endIdx = dl.indexOf(delim);
          if (endIdx !== -1) {
            docLines.push(dl.slice(0, endIdx));
            i++;
            break;
          }
          docLines.push(dl.trim());
          i++;
        }
        parsed.description = docLines.join(' ').replace(/\s+/g, ' ').trim();
        continue;
      }

      // Combine multi-line field expressions if parentheses/brackets are open
      let stmt = stripInlineComment(trimmed);
      let balance = countDelims(stmt);
      while (balance > 0 && i + 1 < rawLines.length) {
        i++;
        const nextLine = stripInlineComment(rawLines[i].trim());
        stmt += ' ' + nextLine;
        balance = countDelims(stmt);
      }

      if (parsed.kind === 'enum') {
        const eqIdx = findTopLevelChar(stmt, '=');
        if (eqIdx > 0) {
          const val = parsePyLiteral(stmt.slice(eqIdx + 1));
          if (typeof val === 'string' || typeof val === 'number') {
            parsed.enumValues.push(val);
          }
        }
        i++;
        continue;
      }

      // Skip model_config = ... or class Config:
      if (stmt.startsWith('model_config') || stmt.startsWith('class Config')) {
        i++;
        continue;
      }

      // Field declaration: name: TypeExpr [= DefaultExpr]
      const colonIdx = findTopLevelChar(stmt, ':');
      if (colonIdx > 0) {
        const fieldName = stmt.slice(0, colonIdx).trim();
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(fieldName)) {
          const rest = stmt.slice(colonIdx + 1).trim();
          const eqIdx = findTopLevelChar(rest, '=');
          const typeExpr = eqIdx === -1 ? rest : rest.slice(0, eqIdx).trim();
          const defaultExpr = eqIdx === -1 ? null : rest.slice(eqIdx + 1).trim();
          parsed.fields.push({ name: fieldName, typeExpr, defaultExpr });
        }
      }

      i++;
    }

    classes.push(parsed);
  }

  return classes;
}

export function parsePydanticInput(input: string): ParseResult {
  try {
    const classes = parseClasses(input);
    const models = classes.filter((c) => c.kind === 'model');
    if (models.length === 0) {
      return {
        ok: false,
        error: 'No Pydantic BaseModel class found. Define at least one `class MyTool(BaseModel):`.',
        format: 'pydantic',
      };
    }

    const classMap = new Map<string, ParsedClass>();
    for (const c of classes) classMap.set(c.name, c);

    const usedDefs = new Set<string>();
    const rootModel = models[models.length - 1];

    const resolveType = (rawType: string): JsonSchema => {
      const t = rawType.trim();

      // Strip quoted forward references like "TreeNode"
      if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
        return resolveType(t.slice(1, -1));
      }

      // PEP 604 Union: A | B | None
      const unionParts = splitTopLevel(t, '|');
      if (unionParts.length > 1) {
        return buildUnion(unionParts);
      }

      // Generic types: Optional[...], Union[...], list[...], dict[...], Literal[...], Annotated[...]
      const genericMatch = t.match(/^([A-Za-z_][A-Za-z0-9_.]*)\[([\s\S]*)\]$/);
      if (genericMatch) {
        const outer = genericMatch[1].split('.').pop()!;
        const inner = genericMatch[2].trim();

        if (outer === 'Optional') {
          return buildUnion([inner, 'None']);
        }
        if (outer === 'Union') {
          return buildUnion(splitTopLevel(inner, ','));
        }
        if (outer === 'Annotated') {
          const parts = splitTopLevel(inner, ',');
          const baseSchema = resolveType(parts[0]);
          for (let j = 1; j < parts.length; j++) {
            if (parts[j].startsWith('Field(')) {
              const meta = parseFieldCall(parts[j]);
              Object.assign(baseSchema, meta.constraints);
            }
          }
          return baseSchema;
        }
        if (outer === 'list' || outer === 'List' || outer === 'Sequence') {
          return { type: 'array', items: resolveType(inner) };
        }
        if (outer === 'set' || outer === 'Set') {
          return { type: 'array', items: resolveType(inner), uniqueItems: true };
        }
        if (outer === 'dict' || outer === 'Dict' || outer === 'Mapping') {
          const parts = splitTopLevel(inner, ',');
          const valSchema = parts.length >= 2 ? resolveType(parts[1]) : {};
          return { type: 'object', additionalProperties: valSchema };
        }
        if (outer === 'Literal') {
          const vals = splitTopLevel(inner, ',').map(parsePyLiteral);
          const allStrings = vals.every((v) => typeof v === 'string');
          const allInts = vals.every((v) => typeof v === 'number' && Number.isInteger(v));
          const schema: JsonSchema = { enum: vals };
          if (allStrings) schema.type = 'string';
          else if (allInts) schema.type = 'integer';
          return schema;
        }
      }

      // Primitive Python types
      switch (t) {
        case 'str':
          return { type: 'string' };
        case 'int':
          return { type: 'integer' };
        case 'float':
          return { type: 'number' };
        case 'bool':
          return { type: 'boolean' };
        case 'None':
          return { type: 'null' };
        case 'Any':
          return {};
        case 'list':
        case 'List':
          return { type: 'array', items: {} };
        case 'dict':
        case 'Dict':
          return { type: 'object' };
        case 'datetime':
        case 'datetime.datetime':
          return { type: 'string', format: 'date-time' };
        case 'date':
        case 'datetime.date':
          return { type: 'string', format: 'date' };
        case 'UUID':
        case 'uuid.UUID':
          return { type: 'string', format: 'uuid' };
        case 'EmailStr':
          return { type: 'string', format: 'email' };
        case 'AnyUrl':
        case 'HttpUrl':
          return { type: 'string', format: 'uri' };
        default:
          break;
      }

      if (classMap.has(t)) {
        usedDefs.add(t);
        return { $ref: `#/$defs/${t}` };
      }

      // Unknown custom type fallback
      return { type: 'string', description: `Python type: ${t}` };
    };

    const buildUnion = (parts: string[]): JsonSchema => {
      const hasNone = parts.some((p) => p.trim() === 'None');
      const nonNone = parts.filter((p) => p.trim() !== 'None');

      if (nonNone.length === 1 && hasNone) {
        const inner = resolveType(nonNone[0]);
        if (typeof inner.type === 'string' && !('$ref' in inner) && !('anyOf' in inner)) {
          return { ...inner, type: [inner.type, 'null'] };
        }
        return { anyOf: [inner, { type: 'null' }] };
      }

      const schemas = nonNone.map(resolveType);
      if (hasNone) schemas.push({ type: 'null' });
      return { anyOf: schemas };
    };

    const buildClassSchema = (cls: ParsedClass): JsonSchema => {
      if (cls.kind === 'enum') {
        const allInts = cls.enumValues.length > 0 && cls.enumValues.every((v) => typeof v === 'number');
        const out: JsonSchema = {
          type: allInts ? 'integer' : 'string',
          enum: cls.enumValues,
        };
        if (cls.description) out.description = cls.description;
        return out;
      }

      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];

      for (const f of cls.fields) {
        const base = resolveType(f.typeExpr);
        let fieldName = f.name;
        let isOptional = false;

        if (f.defaultExpr !== null) {
          const parsedDefault = parseFieldCall(f.defaultExpr);
          if (parsedDefault.alias) fieldName = parsedDefault.alias;
          Object.assign(base, parsedDefault.constraints);
          if (parsedDefault.hasDefault) {
            isOptional = true;
            if (parsedDefault.defaultVal !== undefined) {
              base.default = parsedDefault.defaultVal;
            }
          }
        }

        properties[fieldName] = base;
        if (!isOptional) {
          required.push(fieldName);
        }
      }

      const out: JsonSchema = {
        type: 'object',
        title: cls.name,
        properties,
      };
      if (cls.description) out.description = cls.description;
      if (required.length > 0) out.required = required;
      return out;
    };

    const rootSchema = buildClassSchema(rootModel);

    // Build $defs transitively (in case a def references another def)
    const defs: Record<string, JsonSchema> = {};
    const visited = new Set<string>();
    const queue = Array.from(usedDefs);
    while (queue.length > 0) {
      const defName = queue.shift()!;
      if (visited.has(defName)) continue;
      visited.add(defName);
      const cls = classMap.get(defName);
      if (!cls) continue;
      defs[defName] = buildClassSchema(cls);
      for (const newlyUsed of usedDefs) {
        if (!visited.has(newlyUsed)) queue.push(newlyUsed);
      }
    }

    if (Object.keys(defs).length > 0) {
      rootSchema.$defs = defs;
    }

    return {
      ok: true,
      data: {
        format: 'pydantic',
        name: sanitizeToolName(rootModel.name),
        description: rootModel.description,
        schema: rootSchema,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to parse Pydantic model';
    return { ok: false, error: `Pydantic parse error: ${msg}`, format: 'pydantic' };
  }
}
