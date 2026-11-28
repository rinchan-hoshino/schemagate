# SchemaGate

Cross-LLM tool and structured output schema linter & auto-transpiler.

Live site: [https://rinchan-hoshino.github.io/schemagate/](https://rinchan-hoshino.github.io/schemagate/)

## Features

- **100% client-side TypeScript**: Zero backend, zero external runtime API calls, zero `eval` / `new Function`.
- **Multi-format input parser**: Auto-detects JSON Schema (raw, OpenAI, Anthropic, MCP tool wrappers), Zod (`z.object(...)` with multi-statement refs), and Pydantic v2 (`class ...(BaseModel):` with nested models, `Enum`, and `Field()` constraints).
- **4-target linter & auto-transpiler**:
  - **OpenAI Structured Outputs (`strict: true`)**: Enforces root `type: "object"`, injects `additionalProperties: false`, converts optional properties into required nullable fields, converts `oneOf` -> `anyOf`, and preserves stripped constraints in `description`.
  - **Anthropic Claude (`strict: true`)**: Enforces `additionalProperties: false`, converts `oneOf` -> `anyOf`, prevents `anyOf` + sibling `type`/`properties`, and relocates unsupported grammar constraints into `description`.
  - **Google Gemini (`responseSchema` & `responseJsonSchema`)**: Inlines non-cyclic `$ref`/`$defs`, detects cyclic `$ref` with exact cycle paths, converts nullable type arrays to `nullable: true`, strips unsupported string `format`s and empty `""` enum entries.
  - **MCP (`tools/list` 2020-12 Safe)**: Guarantees explicit `properties: {}` and `additionalProperties: false` even on zero-arg tools, and converts nullable type arrays to `anyOf` for cross-client compatibility.
- **Shareable URL state & Markdown audit**: Compact `#s=...` URL hash persistence, 1-click Copy JSON, and 1-click Copy Markdown audit table.

## Development

```bash
npm install
npm test
npm run build
npm run audit
```
