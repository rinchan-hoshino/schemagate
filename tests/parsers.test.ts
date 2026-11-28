import { describe, it, expect } from 'vitest';
import { detectFormat, parseInput } from '../src/lib/parsers';
import { encodeShareState, decodeShareState } from '../src/lib/share';

describe('Input format detection & JSON parsers', () => {
  it('parses raw JSON Schema and extracts title/description', () => {
    const raw = JSON.stringify({
      title: 'OrderItem',
      description: 'An order line item',
      type: 'object',
      properties: { sku: { type: 'string' } },
      required: ['sku'],
    });
    expect(detectFormat(raw)).toBe('json');
    const res = parseInput(raw, 'auto');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.name).toBe('order_item');
    expect(res.data.description).toBe('An order line item');
    expect(res.data.detectedWrapper).toBe('raw');
  });

  it('unwraps OpenAI, Anthropic, and MCP tool wrappers', () => {
    const openai = parseInput(
      JSON.stringify({
        name: 'extract_user',
        strict: true,
        schema: { type: 'object', properties: { id: { type: 'string' } } },
      })
    );
    expect(openai.ok && openai.data.detectedWrapper === 'openai' && openai.data.name === 'extract_user').toBe(true);

    const claude = parseInput(
      JSON.stringify({
        name: 'search_docs',
        description: 'Search documentation',
        input_schema: { type: 'object', properties: { q: { type: 'string' } } },
      })
    );
    expect(claude.ok && claude.data.detectedWrapper === 'anthropic' && claude.data.name === 'search_docs').toBe(true);

    const mcp = parseInput(
      JSON.stringify({
        name: 'get_health',
        description: 'Cluster health',
        inputSchema: { type: 'object' },
      })
    );
    expect(mcp.ok && mcp.data.detectedWrapper === 'mcp' && mcp.data.name === 'get_health').toBe(true);
  });
});

describe('Zod static AST parser', () => {
  it('parses multi-statement Zod schemas with $defs, constraints, and modifiers', () => {
    const code = `
      const AddressSchema = z.object({
        zip: z.string().length(5).regex(/^\\d{5}$/),
        city: z.string().min(2).max(80),
      });

      export const UserProfile = z.object({
        id: z.string().uuid(),
        email: z.string().email().optional(),
        website: z.string().url().nullable(),
        createdAt: z.string().datetime(),
        age: z.int().min(0).max(130).default(25),
        role: z.enum(["admin", "member"]),
        kind: z.literal("person"),
        tags: z.array(z.string()).min(1),
        meta: z.record(z.string(), z.number()).optional(),
        contact: z.union([z.string(), z.null()]),
        address: AddressSchema,
      }).describe("User profile record");
    `;

    expect(detectFormat(code)).toBe('zod');
    const res = parseInput(code, 'auto');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.name).toBe('user_profile');
    expect(res.data.description).toBe('User profile record');
    const schema = res.data.schema;
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const req = schema.required as string[];

    expect(req).toContain('id');
    expect(req).toContain('address');
    expect(req).not.toContain('email');
    expect(req).not.toContain('age');
    expect(req).not.toContain('meta');

    expect(props.id.format).toBe('uuid');
    expect(props.email.format).toBe('email');
    expect(props.website.type).toEqual(['string', 'null']);
    expect(props.website.format).toBe('uri');
    expect(props.createdAt.format).toBe('date-time');
    expect(props.age.type).toBe('integer');
    expect(props.age.default).toBe(25);
    expect(props.role.enum).toEqual(['admin', 'member']);
    expect(props.kind.const).toBe('person');
    expect(props.address.$ref).toBe('#/$defs/AddressSchema');

    const defs = schema.$defs as Record<string, Record<string, unknown>>;
    expect(defs.AddressSchema).toBeDefined();
    const addrProps = defs.AddressSchema.properties as Record<string, Record<string, unknown>>;
    expect(addrProps.zip.minLength).toBe(5);
    expect(addrProps.zip.maxLength).toBe(5);
    expect(addrProps.zip.pattern).toBe('^\\d{5}$');
  });
});

describe('Pydantic v2 parser', () => {
  it('parses multiple BaseModel classes, Enum, Field() constraints, Optional, and PEP 604 unions', () => {
    const code = `
from enum import Enum
from typing import Optional, Literal, Dict, List
from pydantic import BaseModel, Field

class Priority(str, Enum):
    LOW = "low"
    HIGH = "high"

class Author(BaseModel):
    handle: str = Field(..., min_length=2, max_length=32, pattern="^[a-z0-9_]+$")

class CreateIssue(BaseModel):
    """Create a tracker issue."""
    title: str = Field(..., min_length=5, description="Issue summary")
    author: Author
    priority: Priority = Priority.LOW
    labels: List[str] = Field(default_factory=list, min_items=1)
    score: float = Field(default=0.5, ge=0, le=1)
    mode: Literal["bug", "feature"]
    assignee: Optional[str] = None
    reviewer: str | None = None
    extra: Dict[str, int] = Field(default={})
`;

    expect(detectFormat(code)).toBe('pydantic');
    const res = parseInput(code, 'auto');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.name).toBe('create_issue');
    expect(res.data.description).toBe('Create a tracker issue.');

    const schema = res.data.schema;
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const req = schema.required as string[];

    expect(req).toEqual(['title', 'author', 'mode']);
    expect(props.title.minLength).toBe(5);
    expect(props.title.description).toBe('Issue summary');
    expect(props.author.$ref).toBe('#/$defs/Author');
    expect(props.priority.$ref).toBe('#/$defs/Priority');
    expect(props.score.minimum).toBe(0);
    expect(props.score.maximum).toBe(1);
    expect(props.mode.enum).toEqual(['bug', 'feature']);
    expect(props.assignee.type).toEqual(['string', 'null']);
    expect(props.reviewer.type).toEqual(['string', 'null']);

    const defs = schema.$defs as Record<string, Record<string, unknown>>;
    expect(defs.Author).toBeDefined();
    expect(defs.Priority.enum).toEqual(['low', 'high']);
  });
});

describe('Share URL state encoding', () => {
  it('roundtrips UTF-8 code and options', () => {
    const hash = encodeShareState({
      c: 'const X = z.object({ q: z.string().describe("hello — world") });',
      f: 'zod',
      t: 'mcp',
      gm: 'responseJsonSchema',
    });
    expect(hash.startsWith('#s=')).toBe(true);
    const decoded = decodeShareState(hash);
    expect(decoded).not.toBeNull();
    expect(decoded?.c).toContain('hello — world');
    expect(decoded?.t).toBe('mcp');
    expect(decoded?.gm).toBe('responseJsonSchema');
  });
});
