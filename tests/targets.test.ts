import { describe, it, expect } from 'vitest';
import { parseInput } from '../src/lib/parsers';
import {
  auditAllTargets,
  generateMarkdownAudit,
  transpileOpenAI,
  transpileAnthropic,
  transpileGemini,
  transpileMcp,
} from '../src/lib/targets';
import { PRESETS, getPresetById } from '../src/lib/presets';
import type { JsonSchema } from '../src/lib/types';

describe('4-Target Linter & Auto-Transpiler', () => {
  it('OpenAI strict: enforces additionalProperties: false, all-required nullable, strips unsupported keywords, and wraps properly', () => {
    const preset = getPresetById('ref-optional-trap');
    const parsed = parseInput(preset.code);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const res = transpileOpenAI(parsed.data.schema, parsed.data.name, parsed.data.description, 'wrapped');
    expect(res.status).toBe('auto-fixed');

    const wrapped = res.outputJson as {
      type: string;
      json_schema: { strict: boolean; schema: JsonSchema };
    };
    expect(wrapped.type).toBe('json_schema');
    expect(wrapped.json_schema.strict).toBe(true);

    const s = wrapped.json_schema.schema;
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(['subject', 'priority', 'contact', 'tags', 'notes']);

    const props = s.properties as Record<string, JsonSchema>;
    // subject had minLength/maxLength stripped and preserved in description
    expect(props.subject.minLength).toBeUndefined();
    expect(props.subject.maxLength).toBeUndefined();
    expect(String(props.subject.description)).toContain('(minLength: 5)');
    // priority was optional -> became nullable
    expect(props.priority.type).toEqual(['string', 'null']);
    // tags had uniqueItems stripped
    expect(props.tags.uniqueItems).toBeUndefined();

    // $defs object also gets additionalProperties: false and all-required
    const defs = s.$defs as Record<string, JsonSchema>;
    expect(defs.CustomerContact.additionalProperties).toBe(false);
    expect(defs.CustomerContact.required).toEqual(['email', 'locale']);
  });

  it('OpenAI strict: blocks root non-object schemas', () => {
    const res = transpileOpenAI({ anyOf: [{ type: 'string' }, { type: 'number' }] }, 'bad_root', '', 'bare');
    expect(res.status).toBe('blocked');
    expect(res.issues.some((i) => i.code === 'OPENAI_ROOT_NOT_OBJECT')).toBe(true);
  });

  it('Claude strict: relocates unsupported bounds to description and converts oneOf -> anyOf', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        count: { type: 'integer', minimum: 1, maximum: 50, description: 'Item count' },
        items: { type: 'array', items: { type: 'string' }, minItems: 3 },
        choice: {
          type: 'object',
          oneOf: [{ type: 'string' }, { type: 'integer' }],
        },
      },
    };
    const res = transpileAnthropic(schema, 'my_tool', 'Tool desc');
    expect(res.status).toBe('auto-fixed');

    const out = res.outputJson as { strict: boolean; input_schema: JsonSchema };
    expect(out.strict).toBe(true);
    expect(out.input_schema.additionalProperties).toBe(false);
    const props = out.input_schema.properties as Record<string, JsonSchema>;
    expect(props.count.minimum).toBeUndefined();
    expect(props.count.maximum).toBeUndefined();
    expect(String(props.count.description)).toContain('(minimum: 1)');
    expect(props.items.minItems).toBeUndefined();
    expect(String(props.items.description)).toContain('(minItems: 3)');
    expect(props.choice.oneOf).toBeUndefined();
    expect(props.choice.type).toBeUndefined();
    expect(Array.isArray(props.choice.anyOf)).toBe(true);
  });

  it('Gemini legacy responseSchema: inlines non-cyclic $ref, strips format/additionalProperties/empty enum, converts nullable', () => {
    const preset = getPresetById('ref-optional-trap');
    const parsed = parseInput(preset.code);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const res = transpileGemini(parsed.data.schema, 'responseSchema');
    expect(res.status).toBe('auto-fixed');

    const genCfg = res.outputJson.generationConfig as { responseSchema: JsonSchema };
    const s = genCfg.responseSchema;
    expect(s.$defs).toBeUndefined();
    expect(s.additionalProperties).toBeUndefined();

    const props = s.properties as Record<string, JsonSchema>;
    // contact $ref was inlined
    expect(props.contact.$ref).toBeUndefined();
    expect(props.contact.type).toBe('object');
    const contactProps = props.contact.properties as Record<string, JsonSchema>;
    expect(contactProps.email.format).toBeUndefined();
    expect(String(contactProps.email.description)).toContain('(format: email)');

    // empty "" removed from priority enum
    expect(props.priority.enum).toEqual(['low', 'normal', 'urgent']);

    // notes type: ["string", "null"] -> type: "string", nullable: true
    expect(props.notes.type).toBe('string');
    expect(props.notes.nullable).toBe(true);
  });

  it('Gemini legacy vs modern: blocks cyclic $ref with exact cycle path in legacy, allows in responseJsonSchema', () => {
    const preset = getPresetById('cyclic-tree-defs');
    const parsed = parseInput(preset.code);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const legacy = transpileGemini(parsed.data.schema, 'responseSchema');
    expect(legacy.status).toBe('blocked');
    const cycleIssue = legacy.issues.find((i) => i.code === 'GEMINI_CYCLIC_REF_BLOCKED');
    expect(cycleIssue).toBeDefined();
    expect(cycleIssue?.message).toContain('#/$defs/TreeNode');

    const modern = transpileGemini(parsed.data.schema, 'responseJsonSchema');
    expect(modern.status).toBe('ready');
    const genCfg = modern.outputJson.generationConfig as { responseJsonSchema: JsonSchema };
    expect(genCfg.responseJsonSchema.$defs).toBeDefined();
  });

  it('MCP safe: fixes zero-arg trap with properties: {} + additionalProperties: false and converts type arrays to anyOf', () => {
    const zeroArg = parseInput(getPresetById('zero-arg-mcp-trap').code);
    expect(zeroArg.ok).toBe(true);
    if (!zeroArg.ok) return;

    const mcpZero = transpileMcp(zeroArg.data.schema, zeroArg.data.name, zeroArg.data.description);
    expect(mcpZero.status).toBe('auto-fixed');
    const outZero = mcpZero.outputJson as { inputSchema: JsonSchema };
    expect(outZero.inputSchema.type).toBe('object');
    expect(outZero.inputSchema.properties).toEqual({});
    expect(outZero.inputSchema.additionalProperties).toBe(false);

    // Type array conversion
    const refTrap = parseInput(getPresetById('ref-optional-trap').code);
    expect(refTrap.ok).toBe(true);
    if (!refTrap.ok) return;
    const mcpRef = transpileMcp(refTrap.data.schema, refTrap.data.name, refTrap.data.description);
    const props = (mcpRef.outputJson.inputSchema as JsonSchema).properties as Record<string, JsonSchema>;
    expect(props.notes.anyOf).toEqual([{ type: 'string' }, { type: 'null' }]);
  });

  it('Idempotence: transpile(transpile(x)) produces 0 remaining fixable issues across all presets', () => {
    for (const preset of PRESETS) {
      const parsed = parseInput(preset.code);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;

      // OpenAI idempotence
      const oa1 = transpileOpenAI(parsed.data.schema, parsed.data.name, parsed.data.description, 'bare');
      const oa2 = transpileOpenAI(oa1.outputJson, parsed.data.name, parsed.data.description, 'bare');
      expect(oa2.issues.filter((i) => i.fixApplied).length).toBe(0);

      // Claude idempotence
      const cl1 = transpileAnthropic(parsed.data.schema, parsed.data.name, parsed.data.description);
      const cl2 = transpileAnthropic(
        cl1.outputJson.input_schema as JsonSchema,
        parsed.data.name,
        parsed.data.description
      );
      expect(cl2.issues.filter((i) => i.fixApplied).length).toBe(0);

      // MCP idempotence
      const mcp1 = transpileMcp(parsed.data.schema, parsed.data.name, parsed.data.description);
      const mcp2 = transpileMcp(
        mcp1.outputJson.inputSchema as JsonSchema,
        parsed.data.name,
        parsed.data.description
      );
      expect(mcp2.issues.filter((i) => i.fixApplied).length).toBe(0);

      // Gemini legacy idempotence (for acyclic schemas)
      const gm1 = transpileGemini(parsed.data.schema, 'responseSchema');
      if (gm1.status !== 'blocked') {
        const inner = (gm1.outputJson.generationConfig as { responseSchema: JsonSchema }).responseSchema;
        const gm2 = transpileGemini(inner, 'responseSchema');
        expect(gm2.issues.filter((i) => i.fixApplied).length).toBe(0);
      }
    }
  });

  it('Markdown audit generator produces 4-row provider table with SchemaGate backlink', () => {
    const parsed = parseInput(getPresetById('ref-optional-trap').code);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const all = auditAllTargets(parsed.data);
    const md = generateMarkdownAudit(
      parsed.data,
      all,
      'https://rinchan-hoshino.github.io/schemagate/#s=test'
    );
    expect(md).toContain('| Provider | Status | Auto-fixes | Blockers | Key Rules |');
    expect(md).toContain('OpenAI Strict');
    expect(md).toContain('Claude Strict');
    expect(md).toContain('Gemini responseSchema');
    expect(md).toContain('MCP Safe');
    expect(md).toContain('Validated with [SchemaGate](https://rinchan-hoshino.github.io/schemagate/#s=test)');
  });
});
