import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { translateUiText } from './index';
const root = new URL('../../', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
const css = readFileSync(new URL('src/styles/app.css', root), 'utf8');
const locale = readFileSync(new URL('src/i18n/index.ts', root), 'utf8');
const generalChat = readFileSync(new URL('src/ai/conversation-chat.ts', root), 'utf8');
const confirmDialog = readFileSync(new URL('src/ui/confirm-dialog.ts', root), 'utf8');
const pullToRefresh = readFileSync(new URL('src/ui/pull-to-refresh.ts', root), 'utf8');
const legacyCore = readFileSync(new URL('public/assets/js/legacy/10-app-core.js', root), 'utf8');
const legacyAi = readFileSync(new URL('public/assets/js/legacy/20-editor-and-integrations.js', root), 'utf8');
describe('confirmed interface layout regressions', () => {
  it('localizes known editor type headers without translating user data', () => {
    expect(translateUiText('إضافة أسئلة شائعة','en')).toBe('Add FAQ');
    expect(translateUiText('تعديل عنوان','en')).toBe('Edit heading');
    expect(translateUiText('أسئلة وأجوبة مع microdata (FAQPage).','en')).toBe('Questions and answers with FAQPage microdata.');
    expect(translateUiText('إضافة أسئلة شائعة','ar')).toBe('إضافة أسئلة شائعة');
  });
  it('keeps native-language fields automatic and select/code semantics separate', () => {
    expect(locale).toContain("element.setAttribute('dir', 'auto')");
    expect(locale).toContain("element.matches('select[dir=\"rtl\"]')");
    expect(locale).toContain("document.getElementById('unifiedShell')?.setAttribute('dir'");
    expect(locale).toContain("!element.matches('#unifiedCodeEditor,#unifiedRawHTML')");
    for (const selector of ['.improve-result-box', '.seo-meta-field input,.seo-meta-field textarea', '.tmpl-setup-field input,.tmpl-setup-field textarea', '.smart-result-block']) {
      const rule = css.slice(css.indexOf(selector+'{')).split('}')[0];
      expect(rule).not.toMatch(/direction\s*:\s*rtl/);
    }
    expect(css).toContain('[dir="auto"]:placeholder-shown { direction: rtl; }');
  });
  it('uses the shared ModApp palette in light and dark surfaces', () => {
    expect(css).toContain('--bodyB:var(--lBodyB)');
    expect(css).toContain('--lBodyB:#f9fafb');
    expect(css).toContain('--contentB:var(--lContentB)');
    expect(css).toContain('--contentBa:#f6f6f6');
    expect(css).toContain('--contentBs:#f1f1f0');
    expect(css).toContain('--linkC:var(--lLinkC)');
    expect(css).toContain('--notifC:var(--lNotifC)');
    expect(css).toContain('--bodyB:var(--darkB)');
    expect(css).toContain('--contentB:#252526');
    expect(css).toContain('--contentBs:#303031');
    expect(css).toContain('--contentBa:#252526');
    expect(css).toContain('--contentL:#444444');
    expect(css).not.toContain('--contentBa:#3a3a4a');
    expect(css).toContain('--notifC:rgba(255,255,255,.9)');
  });
  it('shortens the template return label while preserving its destination and SVG', () => {
    expect(html).toMatch(/onclick="openSheet\('templatesSheet'\)"[^>]*aria-label="العودة إلى مكتبة القوالب"[^>]*>[\s\S]*?<svg[\s\S]*?<span>رجوع<\/span><\/button>/);
  });
  it('opens a standalone general-chat sheet from the header without replacing the article assistant tabs', () => {
    expect(html).toMatch(/<button[^>]*onclick="openGeneralChat\(\)"[^>]*id="generalChatToolbarBtn"[^>]*aria-label="دردشة عامة مستقلة"/);
    expect(html).toContain('id="generalChatSheet"');
    expect(html).toContain('id="generalChatHistory"');
    expect(html).toContain('id="generalChatHistoryMenu"');
    expect(html).not.toContain('general-chat-sidebar');
    expect(html).toContain('id="generalChatMessages"');
    expect(html).toContain('id="generalChatSettingsPanel"');
    expect(html).toContain('id="generalChatFileInput"');
    expect(html).toContain('id="generalChatGenerateImageBtn"');
    expect(html).toContain('id="smartAssistantSheet"');
    expect(html).toContain('id="smartChatMessages"');
    expect(html).toContain("setSmartAssistantTab('assistant',this)");
    expect(html).toContain("setSmartAssistantTab('edit',this)");
    expect(html).not.toContain("setSmartAssistantTab('chat',this)");
    expect(html).toContain('id="generalChatArticleLink"');
    expect(generalChat).toContain('jsonMode: !!linked');
    expect(generalChat).toContain('localStorage.setItem(STORAGE_KEY');
    expect(generalChat).toContain('modweebArticleEditor');
    expect(generalChat).not.toMatch(/modweebInsertGeneratedImage|aiTopic/);
    expect(legacyAi).toContain("...(opts.jsonMode ? { text: { format: { type: 'json_object' } } } : {})");
    expect(legacyAi).toContain('jsonMode: true');
    expect(css).toContain('#generalChatSheet.general-chat-sheet');
    expect(css).toContain('.general-chat-history-menu');
    expect(css).not.toContain('.general-chat-sidebar');
    expect(css).toContain('inset-block-end:0!important');
    expect(css).toContain('height:min(88dvh,860px)');
    expect(css).toContain('border-radius:18px 18px 0 0');
    expect(css).not.toContain('inset-block-start:50%!important');
    expect(css).toContain('#generalChatSheet.general-chat-sheet.is-fullscreen');
    expect(css).toContain('#generalChatSheet.general-chat-sheet.show:not(.is-fullscreen)');
    expect(generalChat).toContain("togglePanel('generalChatHistoryMenu')");
    expect(generalChat).toContain("byId('generalChatHistoryNewBtn')?.addEventListener");
    expect(generalChat).toContain("byId('generalChatHistoryCloseBtn')?.addEventListener");
    expect(generalChat).toContain("window.addEventListener('keydown'");
    expect(generalChat).toContain('event.stopImmediatePropagation()');
    expect(generalChat).toContain("sheet.classList.toggle('is-fullscreen')");
    expect(generalChat).toContain('syncFullscreenButton');
    expect(css).toContain('html.mw-visual-viewport-active #generalChatSheet.general-chat-sheet.show:not(.is-fullscreen)');
    expect(css).toContain('html.mw-visual-viewport-active #generalChatSheet.general-chat-sheet.show.is-fullscreen');
  });
  it('uses the in-app confirmation dialog for chat deletion, unsaved refresh, and saved-key clearing', () => {
    expect(confirmDialog).toContain('showConfirmPopup');
    expect(generalChat).toContain('confirmInApp({');
    expect(generalChat).not.toContain('window.confirm(');
    expect(pullToRefresh).toContain('confirmInApp({');
    expect(pullToRefresh).not.toContain('window.confirm(');
    expect(legacyAi).toContain("window.showConfirmPopup('هل تريد حذف جميع المفاتيح المحفوظة؟'");
    expect(legacyAi).not.toMatch(/\bconfirm\s*\(/);
    expect(legacyCore).toContain('confirmBackgroundSheets');
    expect(legacyCore).toContain('window.showConfirmPopup = showConfirmPopup');
    expect(html).toContain('role="alertdialog" aria-modal="true"');
    expect(html).toContain('aria-describedby="confirmSheetMessage"');
  });
  it('keeps the general-chat header controls circular and complete at compact mobile sizes', () => {
    expect(css).toContain('.general-chat-header :is(.sheet-icon-button,.sheet-close-btn)');
    expect(css).toContain('border-radius:50%!important');
    expect(css).toContain('stroke-linejoin:round');
    expect(css).toContain('height:min(88dvh,860px)');
    expect(css).toContain('html.mw-visual-viewport-active #generalChatSheet.general-chat-sheet.show:not(.is-fullscreen)');
  });
  it('keeps the original compact inline chat actions and composer sizing on phones', () => {
    expect(css).toContain('.smart-chat-actions{display:flex;justify-content:flex-end;gap:6px}');
    expect(css).toContain('.smart-chat-compose textarea{width:100%;resize:vertical;min-height:70px;');
    expect(css).toContain('.smart-chat-messages{display:flex;flex-direction:column;gap:8px;flex:1 1 auto;min-height:160px;max-height:46vh;');
    expect(css).not.toContain('.smart-chat-actions { display: grid; grid-template-columns: 1fr 1fr;');
  });
  it('keeps every standalone-chat control wired after replacing the sidebar with a dropdown', () => {
    const boundButtons = [
      'generalChatHistoryToggle', 'generalChatHistoryNewBtn', 'generalChatHistoryCloseBtn', 'generalChatNewBtn',
      'generalChatFullscreenBtn', 'generalChatSettingsBtn', 'generalChatToolsBtn', 'generalChatSettingsClose',
      'generalChatToolsClose', 'generalChatModelSettingsBtn', 'generalChatSearchBtn', 'generalChatOpenManualSearchBtn',
      'generalChatSendBtn', 'generalChatGenerateImageBtn', 'generalChatClearBtn',
    ];
    for (const id of boundButtons) expect(generalChat).toContain(`byId('${id}')?.addEventListener`);
    expect(generalChat).toContain("fileInput?.addEventListener('change'");
    expect(generalChat).toContain("attachButton?.addEventListener('click'");
    expect(generalChat).toContain("input?.addEventListener('keydown'");
    expect(html).toContain("onclick=\"closeSheet('generalChatSheet')\"");
    expect(generalChat).toContain("sheet.classList.toggle('is-fullscreen')");
    expect(generalChat).toContain("label = t(fullscreen ? 'تصغير النافذة' : 'ملء الشاشة')");
  });
});
