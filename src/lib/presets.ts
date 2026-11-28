import type { Preset } from './types';

export const PRESETS: Preset[] = [
  {
    id: 'ref-optional-trap',
    label: '$ref + Optional 400 Trap',
    shortLabel: '$ref + Optional',
    format: 'json',
    recommendedTarget: 'openai',
    summary: 'Nested $defs, optional fields, minLength, and unsupported email format that fail across OpenAI and Gemini.',
    code: JSON.stringify(
      {
        title: 'CreateSupportTicket',
        description: 'File a customer support ticket with optional billing context.',
        type: 'object',
        $defs: {
          CustomerContact: {
            type: 'object',
            properties: {
              email: { type: 'string', format: 'email' },
              locale: { type: 'string', minLength: 2, maxLength: 5 },
            },
            required: ['email'],
          },
        },
        properties: {
          subject: { type: 'string', minLength: 5, maxLength: 120 },
          priority: { type: 'string', enum: ['low', 'normal', 'urgent', ''] },
          contact: { $ref: '#/$defs/CustomerContact' },
          tags: { type: 'array', items: { type: 'string' }, uniqueItems: true },
          notes: { type: ['string', 'null'], default: null },
        },
        required: ['subject', 'contact'],
      },
      null,
      2
    ),
  },
  {
    id: 'pydantic-agent-tool',
    label: 'Pydantic v2 Agent Tool',
    shortLabel: 'Pydantic v2',
    format: 'pydantic',
    recommendedTarget: 'mcp',
    summary: 'Multi-class Pydantic v2 BaseModel with Enum, Field() constraints, Optional union, and defaults.',
    code: `from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field

class Severity(str, Enum):
    LOW = "low"
    HIGH = "high"
    CRITICAL = "critical"

class RepoFilter(BaseModel):
    owner: str = Field(..., min_length=1, description="GitHub organization or user")
    repo: str = Field(..., description="Repository name")

class SearchIssuesTool(BaseModel):
    """Search repository issues with severity and pagination filters."""
    target: RepoFilter
    query: str = Field(..., min_length=3, max_length=200, description="Search query")
    severity: Severity = Severity.HIGH
    limit: int = Field(default=20, ge=1, le=100, description="Max results to return")
    assignee: str | None = None
`,
  },
  {
    id: 'zod-structured-output',
    label: 'Zod Structured Output',
    shortLabel: 'Zod Schema',
    format: 'zod',
    recommendedTarget: 'openai',
    summary: 'Multi-statement Zod schema with nested reference, .optional(), .email(), .min()/.max(), and z.enum().',
    code: `const LineItemSchema = z.object({
  sku: z.string().min(3).describe("Stock keeping unit"),
  quantity: z.int().min(1).max(999),
  unitPrice: z.number().nonnegative(),
});

const InvoiceExtraction = z.object({
  invoiceId: z.string().uuid(),
  vendorEmail: z.string().email().optional(),
  currency: z.enum(["USD", "EUR", "JPY"]),
  issuedAt: z.string().datetime(),
  items: z.array(LineItemSchema).min(1),
  memo: z.string().max(500).nullable().optional(),
}).describe("Structured invoice fields extracted from a PDF");
`,
  },
  {
    id: 'zero-arg-mcp-trap',
    label: 'Zero-Arg MCP Gateway Trap',
    shortLabel: 'Zero-Arg MCP',
    format: 'json',
    recommendedTarget: 'mcp',
    summary: 'Zero-argument MCP tool missing explicit properties: {} and additionalProperties: false.',
    code: JSON.stringify(
      {
        name: 'get_cluster_health',
        description: 'Return current node health and queue depth with no required arguments.',
        inputSchema: {
          type: 'object',
        },
      },
      null,
      2
    ),
  },
  {
    id: 'cyclic-tree-defs',
    label: 'Cyclic Tree ($defs)',
    shortLabel: 'Cyclic Tree',
    format: 'json',
    recommendedTarget: 'gemini',
    summary: 'Recursive TreeNode $ref that triggers Gemini legacy responseSchema 400 state-machine errors.',
    code: JSON.stringify(
      {
        title: 'DirectoryTree',
        description: 'Recursive file system node tree.',
        type: 'object',
        $defs: {
          TreeNode: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              kind: { type: 'string', enum: ['file', 'dir'] },
              children: {
                type: 'array',
                items: { $ref: '#/$defs/TreeNode' },
              },
            },
            required: ['name', 'kind'],
          },
        },
        properties: {
          root: { $ref: '#/$defs/TreeNode' },
        },
        required: ['root'],
      },
      null,
      2
    ),
  },
];

export function getPresetById(id: string): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0];
}
