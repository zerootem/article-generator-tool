import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
const modalDensity = readFileSync(new URL('./modal-density.ts', import.meta.url), 'utf8');
const core = readFileSync(new URL('../../public/assets/js/legacy/10-app-core.js', import.meta.url), 'utf8');
const integrations = readFileSync(new URL('../../public/assets/js/legacy/20-editor-and-integrations.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles/app.css', import.meta.url), 'utf8');

const element = (id, tab) => ({
  id, dataset: tab ? { tab } : {}, hidden: false, attributes: {},
  classList: {
    values: new Set(),
    toggle(name, active) { active ? this.values.add(name) : this.values.delete(name); },
  },
  setAttribute(name, value) { this.attributes[name] = value; },
});
function seoFixture() {
  const buttons = ['score', 'meta', 'tips'].map(tab => element('', tab));
  const panels = ['score', 'meta', 'tips'].map(tab => element('seoTab-' + tab));
  const footer = element('seoFooter');
  const generate = element('seoGenerateMetaBtn');
  const document = {
    querySelector(selector) { return buttons.find(button => selector.includes(`"${button.dataset.tab}"`)); },
    querySelectorAll(selector) { return selector === '.seo-tab-btn' ? buttons : panels; },
    getElementById(id) { return id === footer.id ? footer : id === generate.id ? generate : null; },
  };
  const code = core.slice(core.indexOf('function seoSwitchTab('), core.indexOf('function seoParseArticleDocument('));
  const context = { document };
  runInNewContext(code, context);
  return { ...context, buttons, panels, footer, generate };
}

describe('modal navigation and compact footer regressions', () => {
  it('resolves the active SEO button by tab, even when a caller passes the wrong old index', () => {
    const x = seoFixture();
    x.seoSwitchTab('meta', x.buttons[2]);
    expect(x.buttons.map(b => b.attributes['aria-selected'])).toEqual(['false', 'true', 'false']);
    expect(x.panels.map(p => p.classList.values.has('active'))).toEqual([false, true, false]);
    expect(x.footer.dataset.tab).toBe('meta');
    expect(x.generate.hidden).toBe(false);
  });
  it('hides the metadata generation action outside the metadata tab', () => {
    const x = seoFixture();
    for (const tab of ['score', 'tips']) {
      x.seoSwitchTab(tab);
      expect(x.footer.dataset.tab).toBe(tab);
      expect(x.generate.hidden).toBe(true);
    }
  });
  it('keeps output choices out of the pinned assistant footer', () => {
    const footerStart = html.indexOf('id="smartGenerateFooter"');
    const footer = html.slice(footerStart, html.indexOf('</div>', footerStart));
    expect(footer).not.toContain('id="smartInsertMode"');
    expect(footer).not.toContain('smart-fmt-toggle');
    expect(html).toContain('class="smart-output-options"');
  });
  it('replaces the redundant improve toolbar action with the article outline workflow', () => {
    expect(html).toContain('id="articleOutlineToolbarBtn"');
    expect(html).toContain("onclick=\"openSmartAssistant('outline')\"");
    expect(html).toContain('id="smartOutlinePanel"');
    expect(html).not.toContain('id="improveTextToolbarBtn"');
    expect(html).not.toContain("setSmartAssistantTab('improve'");
    expect(main).toContain("outline: 'smartOutlinePanel'");
    expect(main).not.toContain('smartImprovePanel');
  });
  it('provides editable ordered H2 sections and FAQ before accepting an outline', () => {
    expect(html).toContain('id="articleOutlineSections"');
    expect(html).toContain('id="articleOutlineFaqQuestions"');
    expect(html).toContain('id="addArticleOutlineSection"');
    expect(main).toContain("name === 'outline' ? 'اعتماد المخطط'");
    expect(css).toContain('.article-outline-card');
    expect(css).toContain('@media(max-width:520px){.article-outline-fields{grid-template-columns:1fr}');
  });
  it('appends a matching approved outline without replacing the writer custom request', () => {
    const generate = core.slice(core.indexOf('async function aiGenerateArticle()'), core.indexOf('function aiSelectTitle('));
    expect(generate).toContain('approvedOutlineTitle === effectiveTopic');
    expect(generate).toContain("(document.getElementById('aiCustomRequest')||{}).value || ''");
    expect(generate).toContain('outlineInstruction');
    expect(generate).toContain(".filter(Boolean).join('\\n\\n')");
  });
  it('feeds CSS to Vite for versioned production assets and keeps an export fallback', () => {
    expect(html).toContain('href="/src/styles/app.css"');
    expect(core).toContain('link[rel="stylesheet"][href$=".css"]');
  });
  it('targets disclosure shells, not input borders or generated article disclosures', () => {
    expect(css).toContain('.ai-bottom-sheet details.ai-form-section,');
    expect(css).toContain('.ai-bottom-sheet details.ai-gen-subcard,');
    expect(css).toContain('.ai-bottom-sheet .ai-gen-card:has(details.ai-gen-subcard)');
    expect(css).toContain('border: 1px solid var(--contentL) !important;');
    expect(css).toContain('border-radius: 10px !important;');
    expect(css).toContain('padding-inline: 9px !important;');
    expect(css).not.toMatch(/details\s+\*\s*\{\s*border:\s*0/);
  });
  it('keeps writing modes in equal columns and gives topic inputs a consistent focus treatment', () => {
    expect(css).toContain('html body :is(#smartAssistantSheet, #aiPopup) .writing-mode-grid');
    expect(css).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));');
    expect(css).toContain('html body .ai-bottom-sheet[id] .writing-mode-btn');
    expect(css).toContain('html body #aiPopup #aiGeneratePanel .ai-form-section .sheet-field input:focus');
    expect(css).toContain('html body #aiPopup #aiGeneratePanel #aiCustomRequest { min-height: 72px;');
    expect(css).toContain('grid-template-columns:repeat(4,minmax(0,1fr));gap:6px');
  });
  it('adapts open sheets to the visual viewport while preserving their default dimensions', () => {
    expect(css).toContain('.ai-bottom-sheet,.bb-sheet{position:fixed;bottom:0;left:0;right:0;height:80vh!important;max-height:80vh!important;');
    expect(css).toContain('html.mw-visual-viewport-active .ai-bottom-sheet:not(.unified-element-sheet)');
    expect(css).toContain('height:min(80vh,var(--mw-visible-viewport-height,100dvh))!important');
    expect(modalDensity).toContain('window.visualViewport');
    expect(modalDensity).toContain("root.style.setProperty('--mw-visible-viewport-height'");
  });
  it('announces generation progress and protects against a second concurrent generation', () => {
    const generation = core.slice(core.indexOf('async function aiGenerateArticle()'), core.indexOf('function aiSelectTitle('));
    expect(html).toContain('id="aiProgressBar" class="ai-progress-under-header" role="status" aria-live="polite"');
    expect(generation).toContain('window.modweebArticleGenerationInProgress');
    expect(generation).toContain("btn.setAttribute('aria-busy', 'true')");
    expect(generation).toContain('window.modweebArticleGenerationInProgress = false');
  });
  it('persists only non-secret AI form fields and removes their draft during publish cleanup', () => {
    expect(core).toContain("const KEY = 'modweebAiDraft'");
    expect(core).toContain("'aiCustomRequest'");
    expect(core).toContain("'smartPromptInput'");
    expect(core).toContain("'aiHasConclusion'");
    expect(core).toContain("'aiImagePrompt'");
    expect(core).toContain("bloggerPostSlug:'slug'");
    expect(core).toContain('window.modweebClearAiDraft?.();');
    expect(core).toContain("['aiMainKeyword','aiTopic','aiKeywords','aiCustomRequest'");
    expect(core).not.toContain("'apiKey','aiCustomRequest'");
  });
  it('clears the unsaved flag only after the editor data is stored successfully', () => {
    const save = integrations.slice(integrations.indexOf('window.saveToLocalStorage = function(){'), integrations.indexOf('window.updateBlock = function', integrations.indexOf('window.saveToLocalStorage = function(){')));
    expect(save).toContain("localStorage.setItem('modweebGeneratorV2'");
    expect(save).toContain('window.modweebArticleDirty = false;');
  });
  it('persists Blogger fields changed through title, label and meta suggestion pickers', () => {
    for (const name of ['function pickTitle(t)', 'function pickLabel(label)', 'function pickMeta(meta)']) {
      const start = integrations.indexOf(name);
      const end = integrations.indexOf('\n}', start) + 2;
      expect(integrations.slice(start, end)).toContain('window.modweebSaveBloggerDraft?.();');
    }
  });
  it('uses a light-theme primary accent with AA contrast for small labels', () => {
    expect(css).toContain(':root{--lLinkC:#2563eb;--lHeaderB:#2563eb}');
  });
  it('keeps modal field focus to the normal border weight without a broad glow', () => {
    const focusRules = css.slice(css.indexOf('/* Keep focused fields at their normal border weight'));
    expect(focusRules).toContain(':is(.ai-bottom-sheet[id], .fullscreen-modal)');
    expect(focusRules).toContain('border-color: var(--linkC) !important;');
    expect(focusRules).toContain('outline: none !important;');
    expect(focusRules).toContain('box-shadow: none !important;');
    expect(focusRules).toContain('outline: 1px solid var(--linkC) !important;');
    expect(focusRules).not.toContain('0 0 0 3px');
  });
  it('prevents closed generation-log cards from shrinking and preserves title, badge and metadata rows', () => {
    expect(css).toContain('html body #generationLogBody > .gen-log-item');
    expect(css).toContain('flex: 0 0 auto;');
    expect(css).toContain('min-height: 74px;');
    expect(css).toContain('grid-template-areas: "title badge toggle" "meta meta toggle";');
    expect(css).toContain('html body #generationLogBody > .gen-log-item[open] > summary::after');
  });
  it('keeps the SEO footer and navigation within the SEO modal div stack', () => {
    const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '');
    const stack = [], parents = {};
    for (const match of markup.matchAll(/<\/?div\b[^>]*>/gi)) {
      const tag = match[0];
      if (tag.startsWith('</')) { stack.pop(); continue; }
      const id = tag.match(/\bid="([^"]+)"/)?.[1] || '';
      if (id) parents[id] = [...stack];
      if (tag.includes('class="seo-tabs"')) parents.seoNavigation = [...stack];
      stack.push(id);
    }
    expect(parents.seoFooter).toContain('seoAssistantSheet');
    expect(parents.seoNavigation).toContain('seoAssistantSheet');
    expect(parents['seoTab-score']).toContain('seoAssistantSheet');
  });
});
