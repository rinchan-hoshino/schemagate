export const SITE_ORIGIN = 'https://rinchan-hoshino.github.io';
export const BASE_PATH = '/schemagate';

export function withBase(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${BASE_PATH}${normalized}`;
}

export interface NavRoute {
  path: string;
  href: string;
  navLabel: string;
  title: string;
}

export const NAV_ROUTES: NavRoute[] = [
  {
    path: '/',
    href: withBase('/'),
    navLabel: 'Workbench',
    title: 'SchemaGate — Cross-LLM tool & structured output schema linter',
  },
  {
    path: '/openai-strict-schema/',
    href: withBase('/openai-strict-schema/'),
    navLabel: 'OpenAI Strict',
    title: 'OpenAI strict: true JSON Schema fixer — SchemaGate',
  },
  {
    path: '/gemini-schema-400-fixer/',
    href: withBase('/gemini-schema-400-fixer/'),
    navLabel: 'Gemini 400 Fixer',
    title: 'Google Gemini responseSchema 400 fixer — SchemaGate',
  },
  {
    path: '/pydantic-zod-to-mcp/',
    href: withBase('/pydantic-zod-to-mcp/'),
    navLabel: 'Pydantic / Zod to MCP',
    title: 'Pydantic v2 & Zod to MCP & Claude schema converter — SchemaGate',
  },
];
