import type { JsonSchema, ParseResult } from '../types';
import { sanitizeToolName } from './json';

type TokenType =
  | 'ident'
  | 'string'
  | 'number'
  | 'regex'
  | 'punct'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

function tokenizeZod(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = src.length;

  const canBeRegex = (): boolean => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.type === 'punct') {
      return ['(', '[', ',', ':', '=', ';', '{'].includes(prev.value);
    }
    return prev.type === 'ident' && ['return', 'const', 'let', 'var'].includes(prev.value);
  };

  while (i < n) {
    const ch = src[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }

    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // Regex literal
    if (ch === '/' && canBeRegex()) {
      const start = i;
      i++;
      let pattern = '';
      let inClass = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          pattern += c + src[i + 1];
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i++;
          break;
        }
        pattern += c;
        i++;
      }
      // Consume regex flags
      while (i < n && /[a-z]/i.test(src[i])) i++;
      tokens.push({ type: 'regex', value: pattern, pos: start });
      continue;
    }

    // String literal (', ", `)
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const start = i;
      i++;
      let val = '';
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < n) {
          const next = src[i + 1];
          if (next === 'n') val += '\n';
          else if (next === 't') val += '\t';
          else if (next === 'r') val += '\r';
          else val += next;
          i += 2;
        } else {
          val += src[i];
          i++;
        }
      }
      if (i >= n) {
        throw new Error(`Unterminated string literal at offset ${start}`);
      }
      i++; // closing quote
      tokens.push({ type: 'string', value: val, pos: start });
      continue;
    }

    // Number literal (including negative numbers)
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(src[i + 1] || ''))) {
      const start = i;
      if (ch === '-') i++;
      while (i < n && /[0-9._]/.test(src[i])) i++;
      tokens.push({ type: 'number', value: src.slice(start, i).replace(/_/g, ''), pos: start });
      continue;
    }

    // Identifier
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i;
      while (i < n && /[a-zA-Z0-9_$]/.test(src[i])) i++;
      tokens.push({ type: 'ident', value: src.slice(start, i), pos: start });
      continue;
    }

    // Arrow or single-char punctuation
    if (ch === '=' && src[i + 1] === '>') {
      tokens.push({ type: 'punct', value: '=>', pos: i });
      i += 2;
      continue;
    }
    if ('(){}[],:;.=<>?'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch, pos: i });
      i++;
      continue;
    }

    throw new Error(`Unexpected character "${ch}" at offset ${i}`);
  }

  tokens.push({ type: 'eof', value: '', pos: n });
  return tokens;
}

interface ParsedZodSchema {
  schema: JsonSchema;
  optional: boolean;
  nullable: boolean;
}

class ZodParser {
  private tokens: Token[];
  private pos = 0;
  private defs = new Map<string, ParsedZodSchema>();
  private usedDefs = new Set<string>();

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    return this.tokens[this.pos + offset] ?? this.tokens[this.tokens.length - 1];
  }

  private next(): Token {
    const t = this.peek();
    if (t.type !== 'eof') this.pos++;
    return t;
  }

  private matchPunct(val: string): boolean {
    if (this.peek().type === 'punct' && this.peek().value === val) {
      this.next();
      return true;
    }
    return false;
  }

  private expectPunct(val: string): void {
    const t = this.next();
    if (t.type !== 'punct' || t.value !== val) {
      throw new Error(`Expected "${val}" but got "${t.value || t.type}" at offset ${t.pos}`);
    }
  }

  private matchIdent(val: string): boolean {
    if (this.peek().type === 'ident' && this.peek().value === val) {
      this.next();
      return true;
    }
    return false;
  }

  private skipImportStatement(): void {
    while (this.peek().type !== 'eof') {
      const t = this.next();
      if (t.type === 'punct' && t.value === ';') return;
      if (t.type === 'ident' && t.value === 'from') {
        if (this.peek().type === 'string') this.next();
        this.matchPunct(';');
        return;
      }
    }
  }

  parseProgram(): { rootName: string; root: ParsedZodSchema; defs: Record<string, JsonSchema> } {
    let lastName = 'zod_schema';
    let lastExpr: ParsedZodSchema | null = null;

    while (this.peek().type !== 'eof') {
      if (this.matchIdent('import')) {
        this.skipImportStatement();
        continue;
      }

      if (this.matchIdent('export')) {
        if (this.matchIdent('default')) {
          lastExpr = this.parseZodExpr();
          this.matchPunct(';');
          continue;
        }
      }

      if (
        this.peek().type === 'ident' &&
        ['const', 'let', 'var'].includes(this.peek().value)
      ) {
        this.next();
        const nameTok = this.next();
        if (nameTok.type !== 'ident') {
          throw new Error(`Expected variable name at offset ${nameTok.pos}`);
        }
        // Optional TypeScript type annotation `: z.ZodType<...>`
        if (this.matchPunct(':')) {
          this.skipTypeAnnotation();
        }
        this.expectPunct('=');
        const expr = this.parseZodExpr();
        this.defs.set(nameTok.value, expr);
        lastName = nameTok.value;
        lastExpr = expr;
        this.matchPunct(';');
        continue;
      }

      if (this.matchIdent('type') || this.matchIdent('interface')) {
        // Skip TS type/interface declarations
        while (this.peek().type !== 'eof' && !(this.peek().type === 'punct' && this.peek().value === ';')) {
          if (this.peek().type === 'punct' && this.peek().value === '{') {
            this.skipBalanced('{', '}');
            break;
          }
          this.next();
        }
        this.matchPunct(';');
        continue;
      }

      lastExpr = this.parseZodExpr();
      this.matchPunct(';');
    }

    if (!lastExpr) {
      throw new Error('No Zod schema expression found.');
    }

    const defsOut: Record<string, JsonSchema> = {};
    for (const defName of this.usedDefs) {
      const def = this.defs.get(defName);
      if (def) {
        defsOut[defName] = applyNullability(def.schema, def.nullable);
      }
    }

    return { rootName: lastName, root: lastExpr, defs: defsOut };
  }

  private skipTypeAnnotation(): void {
    let angle = 0;
    let paren = 0;
    while (this.peek().type !== 'eof') {
      const t = this.peek();
      if (t.type === 'punct') {
        if (t.value === '=' && angle === 0 && paren === 0) return;
        if (t.value === '<') angle++;
        else if (t.value === '>') angle = Math.max(0, angle - 1);
        else if (t.value === '(') paren++;
        else if (t.value === ')') paren = Math.max(0, paren - 1);
      }
      this.next();
    }
  }

  private skipBalanced(open: string, close: string): void {
    this.expectPunct(open);
    let depth = 1;
    while (depth > 0 && this.peek().type !== 'eof') {
      const t = this.next();
      if (t.type === 'punct' && t.value === open) depth++;
      else if (t.type === 'punct' && t.value === close) depth--;
    }
  }

  private parseZodExpr(): ParsedZodSchema {
    let current = this.parsePrimaryZod();

    // Parse chained method calls: .optional().describe("...")
    while (this.matchPunct('.')) {
      const methodTok = this.next();
      if (methodTok.type !== 'ident') {
        throw new Error(`Expected method name after "." at offset ${methodTok.pos}`);
      }
      const method = methodTok.value;
      const args = this.parseCallArgs();
      current = this.applyMethod(current, method, args);
    }

    // Optional `as const`
    if (this.matchIdent('as')) {
      this.next();
    }

    return current;
  }

  private parsePrimaryZod(): ParsedZodSchema {
    const t = this.peek();
    if (t.type !== 'ident') {
      throw new Error(`Expected Zod expression or schema reference at offset ${t.pos}`);
    }

    // Reference to previously declared const schema
    if (t.value !== 'z' && this.defs.has(t.value)) {
      const refName = this.next().value;
      this.usedDefs.add(refName);
      return {
        schema: { $ref: `#/$defs/${refName}` },
        optional: false,
        nullable: false,
      };
    }

    if (t.value === 'z') {
      this.next();
      this.expectPunct('.');
      const fnTok = this.next();
      if (fnTok.type !== 'ident') {
        throw new Error(`Expected z.<type> method at offset ${fnTok.pos}`);
      }
      return this.parseZConstructor(fnTok.value);
    }

    throw new Error(`Unknown identifier "${t.value}" at offset ${t.pos}. Declare referenced schemas with const before using them.`);
  }

  private parseZConstructor(name: string): ParsedZodSchema {
    switch (name) {
      case 'object': {
        this.expectPunct('(');
        const shape = this.parseObjectShape();
        this.matchPunct(',');
        // Skip optional 2nd arg (options)
        if (!(this.peek().type === 'punct' && this.peek().value === ')')) {
          this.parseLiteralValue();
        }
        this.expectPunct(')');
        return { schema: shape, optional: false, nullable: false };
      }
      case 'string': {
        this.skipArgs();
        return { schema: { type: 'string' }, optional: false, nullable: false };
      }
      case 'number': {
        this.skipArgs();
        return { schema: { type: 'number' }, optional: false, nullable: false };
      }
      case 'int': {
        this.skipArgs();
        return { schema: { type: 'integer' }, optional: false, nullable: false };
      }
      case 'boolean': {
        this.skipArgs();
        return { schema: { type: 'boolean' }, optional: false, nullable: false };
      }
      case 'null': {
        this.skipArgs();
        return { schema: { type: 'null' }, optional: false, nullable: false };
      }
      case 'any':
      case 'unknown': {
        this.skipArgs();
        return { schema: {}, optional: false, nullable: false };
      }
      case 'enum': {
        this.expectPunct('(');
        const vals = this.parseLiteralArray();
        // Optional `as const`
        if (this.matchIdent('as')) this.next();
        this.matchPunct(',');
        if (!(this.peek().type === 'punct' && this.peek().value === ')')) {
          this.parseLiteralValue();
        }
        this.expectPunct(')');
        return { schema: { type: 'string', enum: vals }, optional: false, nullable: false };
      }
      case 'literal': {
        this.expectPunct('(');
        const val = this.parseLiteralValue();
        this.matchPunct(',');
        if (!(this.peek().type === 'punct' && this.peek().value === ')')) {
          this.parseLiteralValue();
        }
        this.expectPunct(')');
        const type =
          typeof val === 'string'
            ? 'string'
            : typeof val === 'number'
              ? Number.isInteger(val)
                ? 'integer'
                : 'number'
              : typeof val === 'boolean'
                ? 'boolean'
                : 'null';
        return { schema: { type, const: val }, optional: false, nullable: false };
      }
      case 'array': {
        this.expectPunct('(');
        const item = this.parseZodExpr();
        this.matchPunct(',');
        if (!(this.peek().type === 'punct' && this.peek().value === ')')) {
          this.parseLiteralValue();
        }
        this.expectPunct(')');
        return {
          schema: { type: 'array', items: applyNullability(item.schema, item.nullable) },
          optional: false,
          nullable: false,
        };
      }
      case 'union': {
        this.expectPunct('(');
        this.expectPunct('[');
        const branches: JsonSchema[] = [];
        while (!(this.peek().type === 'punct' && this.peek().value === ']')) {
          const item = this.parseZodExpr();
          branches.push(applyNullability(item.schema, item.nullable));
          if (!this.matchPunct(',')) break;
        }
        this.expectPunct(']');
        this.matchPunct(',');
        if (!(this.peek().type === 'punct' && this.peek().value === ')')) {
          this.parseLiteralValue();
        }
        this.expectPunct(')');
        return { schema: { anyOf: branches }, optional: false, nullable: false };
      }
      case 'record': {
        this.expectPunct('(');
        const first = this.parseZodExpr();
        let valSchema = first;
        if (this.matchPunct(',')) {
          if (!(this.peek().type === 'punct' && this.peek().value === ')')) {
            valSchema = this.parseZodExpr();
          }
        }
        this.matchPunct(',');
        this.expectPunct(')');
        return {
          schema: {
            type: 'object',
            additionalProperties: applyNullability(valSchema.schema, valSchema.nullable),
          },
          optional: false,
          nullable: false,
        };
      }
      case 'optional': {
        this.expectPunct('(');
        const inner = this.parseZodExpr();
        this.expectPunct(')');
        return { ...inner, optional: true };
      }
      case 'nullable': {
        this.expectPunct('(');
        const inner = this.parseZodExpr();
        this.expectPunct(')');
        return { ...inner, nullable: true };
      }
      case 'lazy': {
        this.expectPunct('(');
        if (this.matchPunct('(')) this.expectPunct(')');
        this.expectPunct('=>');
        const inner = this.parseZodExpr();
        this.expectPunct(')');
        return inner;
      }
      default:
        throw new Error(`Unsupported Zod constructor "z.${name}"`);
    }
  }

  private parseObjectShape(): JsonSchema {
    this.expectPunct('{');
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];

    while (!(this.peek().type === 'punct' && this.peek().value === '}')) {
      const keyTok = this.next();
      if (keyTok.type !== 'ident' && keyTok.type !== 'string') {
        throw new Error(`Expected property name in z.object at offset ${keyTok.pos}`);
      }
      const key = keyTok.value;
      this.expectPunct(':');
      const field = this.parseZodExpr();
      properties[key] = applyNullability(field.schema, field.nullable);
      if (!field.optional) {
        required.push(key);
      }
      if (!this.matchPunct(',')) break;
    }

    this.expectPunct('}');
    const out: JsonSchema = { type: 'object', properties };
    if (required.length > 0) {
      out.required = required;
    }
    return out;
  }

  private skipArgs(): void {
    if (!this.matchPunct('(')) return;
    let depth = 1;
    while (depth > 0 && this.peek().type !== 'eof') {
      const t = this.next();
      if (t.type === 'punct' && t.value === '(') depth++;
      else if (t.type === 'punct' && t.value === ')') depth--;
    }
  }

  private parseCallArgs(): unknown[] {
    this.expectPunct('(');
    const args: unknown[] = [];
    while (!(this.peek().type === 'punct' && this.peek().value === ')')) {
      args.push(this.parseLiteralValue());
      if (!this.matchPunct(',')) break;
    }
    this.expectPunct(')');
    return args;
  }

  private parseLiteralArray(): unknown[] {
    this.expectPunct('[');
    const arr: unknown[] = [];
    while (!(this.peek().type === 'punct' && this.peek().value === ']')) {
      arr.push(this.parseLiteralValue());
      if (!this.matchPunct(',')) break;
    }
    this.expectPunct(']');
    return arr;
  }

  private parseLiteralObject(): Record<string, unknown> {
    this.expectPunct('{');
    const obj: Record<string, unknown> = {};
    while (!(this.peek().type === 'punct' && this.peek().value === '}')) {
      const keyTok = this.next();
      if (keyTok.type !== 'ident' && keyTok.type !== 'string') {
        throw new Error(`Expected object key at offset ${keyTok.pos}`);
      }
      this.expectPunct(':');
      obj[keyTok.value] = this.parseLiteralValue();
      if (!this.matchPunct(',')) break;
    }
    this.expectPunct('}');
    return obj;
  }

  private parseLiteralValue(): unknown {
    const t = this.peek();
    if (t.type === 'string') {
      this.next();
      return t.value;
    }
    if (t.type === 'regex') {
      this.next();
      return t.value;
    }
    if (t.type === 'number') {
      this.next();
      return Number(t.value);
    }
    if (t.type === 'ident') {
      this.next();
      if (t.value === 'true') return true;
      if (t.value === 'false') return false;
      if (t.value === 'null') return null;
      if (t.value === 'undefined') return undefined;
      return t.value;
    }
    if (t.type === 'punct' && t.value === '[') {
      return this.parseLiteralArray();
    }
    if (t.type === 'punct' && t.value === '{') {
      return this.parseLiteralObject();
    }
    throw new Error(`Expected literal argument at offset ${t.pos}, got "${t.value || t.type}"`);
  }

  private applyMethod(cur: ParsedZodSchema, method: string, args: unknown[]): ParsedZodSchema {
    const s: JsonSchema = { ...cur.schema };
    let optional = cur.optional;
    let nullable = cur.nullable;

    switch (method) {
      case 'optional':
        optional = true;
        break;
      case 'nullable':
        nullable = true;
        break;
      case 'nullish':
        optional = true;
        nullable = true;
        break;
      case 'default':
        optional = true;
        if (args.length > 0 && args[0] !== undefined) {
          s.default = args[0];
        }
        break;
      case 'describe':
        if (typeof args[0] === 'string') {
          s.description = args[0];
        }
        break;
      case 'min':
        if (typeof args[0] === 'number') {
          if (s.type === 'string') s.minLength = args[0];
          else if (s.type === 'array') s.minItems = args[0];
          else s.minimum = args[0];
        }
        break;
      case 'max':
        if (typeof args[0] === 'number') {
          if (s.type === 'string') s.maxLength = args[0];
          else if (s.type === 'array') s.maxItems = args[0];
          else s.maximum = args[0];
        }
        break;
      case 'length':
        if (typeof args[0] === 'number') {
          if (s.type === 'string') {
            s.minLength = args[0];
            s.maxLength = args[0];
          } else if (s.type === 'array') {
            s.minItems = args[0];
            s.maxItems = args[0];
          }
        }
        break;
      case 'nonempty':
        if (s.type === 'string') s.minLength = 1;
        else if (s.type === 'array') s.minItems = 1;
        break;
      case 'int':
        s.type = 'integer';
        break;
      case 'positive':
        s.exclusiveMinimum = 0;
        break;
      case 'nonnegative':
        s.minimum = 0;
        break;
      case 'email':
        s.format = 'email';
        break;
      case 'url':
        s.format = 'uri';
        break;
      case 'uuid':
        s.format = 'uuid';
        break;
      case 'datetime':
        s.format = 'date-time';
        break;
      case 'regex':
        if (typeof args[0] === 'string') {
          s.pattern = args[0];
        }
        break;
      case 'strict':
        if (s.type === 'object') {
          s.additionalProperties = false;
        }
        break;
      case 'passthrough':
        if (s.type === 'object') {
          s.additionalProperties = true;
        }
        break;
      default:
        // Ignore unknown refinement methods like .trim(), .transform() cleanly
        break;
    }

    return { schema: s, optional, nullable };
  }
}

function applyNullability(schema: JsonSchema, nullable: boolean): JsonSchema {
  if (!nullable) return schema;
  if (typeof schema.type === 'string' && !('$ref' in schema) && !('anyOf' in schema)) {
    return { ...schema, type: [schema.type, 'null'] };
  }
  return { anyOf: [schema, { type: 'null' }] };
}

export function parseZodInput(input: string): ParseResult {
  try {
    const tokens = tokenizeZod(input);
    const parser = new ZodParser(tokens);
    const { rootName, root, defs } = parser.parseProgram();
    const rootSchema: JsonSchema = { ...applyNullability(root.schema, root.nullable) };
    if (Object.keys(defs).length > 0) {
      rootSchema.$defs = defs;
    }
    return {
      ok: true,
      data: {
        format: 'zod',
        name: sanitizeToolName(rootName.replace(/Schema$/, '')),
        description: typeof rootSchema.description === 'string' ? rootSchema.description : '',
        schema: rootSchema,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to parse Zod schema';
    return { ok: false, error: `Zod parse error: ${msg}`, format: 'zod' };
  }
}
