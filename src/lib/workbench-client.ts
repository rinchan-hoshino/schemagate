import { parseInput } from './parsers';
import { auditAllTargets, generateMarkdownAudit } from './targets';
import { getPresetById } from './presets';
import { decodeShareState, encodeShareState } from './share';
import type {
  FormatPreference,
  GeminiMode,
  OpenAIWrapperMode,
  ParsedInput,
  TargetId,
  TargetResult,
} from './types';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatStatusBadge(r: TargetResult): string {
  const count = r.issues.length;
  if (r.status === 'ready') return count > 0 ? `Ready (${count} warn)` : 'Ready';
  if (r.status === 'auto-fixed') return `Auto-fixed (${count})`;
  return `Blocked (${count})`;
}

export function initWorkbench(): void {
  const root = document.getElementById('schemagateWorkbench');
  if (!root) return;

  const inputEl = document.getElementById('schemaInput') as HTMLTextAreaElement;
  const nameEl = document.getElementById('toolNameInput') as HTMLInputElement;
  const descEl = document.getElementById('toolDescInput') as HTMLInputElement;
  const detectedEl = document.getElementById('detectedFormatNote') as HTMLElement;
  const parseErrEl = document.getElementById('parseErrorBanner') as HTMLElement;
  const outputCodeEl = document.getElementById('outputCode') as HTMLElement;
  const diagToggleEl = document.getElementById('diagnosticsToggle') as HTMLButtonElement;
  const diagSummaryEl = document.getElementById('diagnosticsSummary') as HTMLElement;
  const diagChevronEl = document.getElementById('diagnosticsChevron') as HTMLElement;
  const diagListEl = document.getElementById('diagnosticsList') as HTMLUListElement;
  const openaiModeWrap = document.getElementById('openaiModeWrap') as HTMLElement;
  const geminiModeWrap = document.getElementById('geminiModeWrap') as HTMLElement;

  const copyJsonBtn = document.getElementById('copyJsonBtn') as HTMLButtonElement;
  const copyMdBtn = document.getElementById('copyMdBtn') as HTMLButtonElement;
  const copyShareBtn = document.getElementById('copyShareBtn') as HTMLButtonElement;

  const presetBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-preset-id]'));
  const formatBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-format]'));
  const targetBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-target]'));
  const openaiModeBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-openai-mode]'));
  const geminiModeBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-gemini-mode]'));

  let activeFormat: FormatPreference = 'auto';
  let activeTarget: TargetId = (root.dataset.defaultTarget as TargetId) || 'openai';
  let openaiMode: OpenAIWrapperMode =
    (root.dataset.defaultOpenaiMode as OpenAIWrapperMode) || 'wrapped';
  let geminiMode: GeminiMode =
    (root.dataset.defaultGeminiMode as GeminiMode) || 'responseSchema';
  let activePresetId: string | null = root.dataset.defaultPreset || 'ref-optional-trap';
  let manualMetaOverride = false;
  let lastParsed: ParsedInput | null = null;
  let lastResults: Record<TargetId, TargetResult> | null = null;

  // Hydrate from URL hash if present
  const restored = decodeShareState(window.location.hash);
  if (restored) {
    inputEl.value = restored.c;
    if (restored.f) activeFormat = restored.f;
    if (restored.t) activeTarget = restored.t;
    if (restored.om) openaiMode = restored.om;
    if (restored.gm) geminiMode = restored.gm;
    if (restored.n !== undefined || restored.d !== undefined) {
      manualMetaOverride = true;
      if (restored.n !== undefined) nameEl.value = restored.n;
      if (restored.d !== undefined) descEl.value = restored.d;
    }
    activePresetId = null;
  }

  const syncControlStates = () => {
    presetBtns.forEach((b) =>
      b.setAttribute('aria-pressed', b.dataset.presetId === activePresetId ? 'true' : 'false')
    );
    formatBtns.forEach((b) =>
      b.setAttribute('aria-pressed', b.dataset.format === activeFormat ? 'true' : 'false')
    );
    targetBtns.forEach((b) =>
      b.setAttribute('aria-selected', b.dataset.target === activeTarget ? 'true' : 'false')
    );
    openaiModeBtns.forEach((b) =>
      b.setAttribute('aria-pressed', b.dataset.openaiMode === openaiMode ? 'true' : 'false')
    );
    geminiModeBtns.forEach((b) =>
      b.setAttribute('aria-pressed', b.dataset.geminiMode === geminiMode ? 'true' : 'false')
    );
    openaiModeWrap.hidden = activeTarget !== 'openai';
    geminiModeWrap.hidden = activeTarget !== 'gemini';
  };

  const buildShareUrl = (): string => {
    const hash = encodeShareState({
      c: inputEl.value,
      f: activeFormat,
      t: activeTarget,
      om: openaiMode,
      gm: geminiMode,
      ...(manualMetaOverride ? { n: nameEl.value, d: descEl.value } : {}),
    });
    return `${window.location.origin}${window.location.pathname}${hash}`;
  };

  const render = (syncHash = false) => {
    syncControlStates();

    const parsed = parseInput(inputEl.value, activeFormat);
    if (!parsed.ok) {
      lastParsed = null;
      lastResults = null;
      detectedEl.textContent = `Format: ${parsed.format.toUpperCase()} (parse error)`;
      parseErrEl.textContent = parsed.error;
      parseErrEl.hidden = false;
      outputCodeEl.textContent = '// Fix input syntax errors to generate transpiled schemas.';
      diagSummaryEl.textContent = 'Diagnostics (parse error)';
      diagListEl.innerHTML = `<li class="diag-item"><p class="diag-msg">${escapeHtml(parsed.error)}</p></li>`;
      return;
    }

    parseErrEl.hidden = true;
    lastParsed = parsed.data;

    const wrapperLabel =
      parsed.data.format === 'json' && parsed.data.detectedWrapper && parsed.data.detectedWrapper !== 'raw'
        ? ` (${parsed.data.detectedWrapper} wrapper)`
        : '';
    detectedEl.textContent = `Detected: ${parsed.data.format.toUpperCase()}${wrapperLabel}`;

    if (!manualMetaOverride) {
      nameEl.value = parsed.data.name;
      descEl.value = parsed.data.description;
    }

    const results = auditAllTargets(parsed.data, {
      toolName: nameEl.value.trim() || parsed.data.name,
      toolDescription: descEl.value,
      openaiMode,
      geminiMode,
    });
    lastResults = results;

    (['openai', 'anthropic', 'gemini', 'mcp'] as TargetId[]).forEach((tid) => {
      const badge = root.querySelector<HTMLElement>(`[data-status-badge="${tid}"]`);
      if (!badge) return;
      const r = results[tid];
      badge.className = `status-pill status-${r.status}`;
      badge.textContent = formatStatusBadge(r);
    });

    const cur = results[activeTarget];
    outputCodeEl.textContent = JSON.stringify(cur.outputJson, null, 2);

    const n = cur.issues.length;
    const fixes = cur.issues.filter((i) => i.fixApplied).length;
    const blockers = cur.issues.filter((i) => i.severity === 'error' && !i.fixApplied).length;
    const detailBits: string[] = [];
    if (blockers > 0) detailBits.push(`${blockers} blocked`);
    if (fixes > 0) detailBits.push(`${fixes} auto-fixed`);
    const suffix = detailBits.length > 0 ? ` — ${detailBits.join(', ')}` : '';
    diagSummaryEl.textContent = `Diagnostics (${n} ${n === 1 ? 'finding' : 'findings'}${suffix})`;

    if (cur.issues.length === 0) {
      diagListEl.innerHTML =
        '<li class="diag-empty">No compatibility issues found for this target.</li>';
    } else {
      diagListEl.innerHTML = cur.issues
        .map((issue) => {
          const sevLabel = issue.severity === 'error' ? 'Error' : 'Warn';
          const fixHtml = issue.fixApplied
            ? `<p class="diag-fix">Auto-fix: ${escapeHtml(issue.fixApplied)}</p>`
            : '';
          return `<li class="diag-item">
            <div class="diag-head">
              <span class="diag-sev diag-sev-${issue.severity}">${sevLabel}</span>
              <span class="diag-path">${escapeHtml(issue.path)}</span>
              <span class="diag-code">${escapeHtml(issue.code)}</span>
            </div>
            <p class="diag-msg">${escapeHtml(issue.message)}</p>
            ${fixHtml}
          </li>`;
        })
        .join('');
    }

    if (syncHash) {
      const hash = encodeShareState({
        c: inputEl.value,
        f: activeFormat,
        t: activeTarget,
        om: openaiMode,
        gm: geminiMode,
        ...(manualMetaOverride ? { n: nameEl.value, d: descEl.value } : {}),
      });
      if (hash.length < 4000) {
        window.history.replaceState(null, '', hash);
      }
    }
  };

  // Event wiring
  let debounceTimer: number | null = null;
  inputEl.addEventListener('input', () => {
    activePresetId = null;
    if (debounceTimer) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => render(true), 80);
  });

  nameEl.addEventListener('input', () => {
    manualMetaOverride = true;
    render(true);
  });

  descEl.addEventListener('input', () => {
    manualMetaOverride = true;
    render(true);
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = btn.dataset.presetId || 'ref-optional-trap';
      const preset = getPresetById(pid);
      activePresetId = preset.id;
      activeFormat = 'auto';
      manualMetaOverride = false;
      inputEl.value = preset.code;
      render(true);
    });
  });

  formatBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFormat = (btn.dataset.format as FormatPreference) || 'auto';
      render(true);
    });
  });

  targetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTarget = (btn.dataset.target as TargetId) || 'openai';
      render(true);
    });
  });

  openaiModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      openaiMode = (btn.dataset.openaiMode as OpenAIWrapperMode) || 'wrapped';
      render(true);
    });
  });

  geminiModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      geminiMode = (btn.dataset.geminiMode as GeminiMode) || 'responseSchema';
      render(true);
    });
  });

  diagToggleEl.addEventListener('click', () => {
    const expanded = diagToggleEl.getAttribute('aria-expanded') === 'true';
    const next = !expanded;
    diagToggleEl.setAttribute('aria-expanded', String(next));
    diagListEl.hidden = !next;
    diagChevronEl.textContent = next ? 'Hide details' : 'Show details';
  });

  const flashButton = (btn: HTMLButtonElement, label: string) => {
    const prev = btn.textContent || '';
    btn.textContent = label;
    window.setTimeout(() => {
      btn.textContent = prev;
    }, 1500);
  };

  copyJsonBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(outputCodeEl.textContent || '');
      flashButton(copyJsonBtn, 'Copied JSON');
    } catch {
      flashButton(copyJsonBtn, 'Copy failed');
    }
  });

  copyMdBtn.addEventListener('click', async () => {
    if (!lastParsed || !lastResults) return;
    const md = generateMarkdownAudit(lastParsed, lastResults, buildShareUrl());
    try {
      await navigator.clipboard.writeText(md);
      flashButton(copyMdBtn, 'Copied Markdown');
    } catch {
      flashButton(copyMdBtn, 'Copy failed');
    }
  });

  copyShareBtn.addEventListener('click', async () => {
    const url = buildShareUrl();
    window.history.replaceState(null, '', new URL(url).hash);
    try {
      await navigator.clipboard.writeText(url);
      flashButton(copyShareBtn, 'Link copied');
    } catch {
      flashButton(copyShareBtn, 'Copy failed');
    }
  });

  render(false);
}
