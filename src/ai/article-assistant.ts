import { articleOutlineMarkdown, formatArticleOutlineInstruction, normalizeArticleOutline, type ArticleOutline, type ArticleOutlineSection } from './article-outline';
import { applyArticlePatchOperations, normalizeArticlePatchOperations, type ArticlePatchOperation } from './article-patch';
import { buildManusChatPrompts, buildSmartChatPrompts, hasMissingWebSources, isExplicitDeletionRequest, validateSmartChatResponse } from './article-assistant-contracts';
import { buildStructureRepairPrompt, inspectArticleStructure, type ArticleStructureReport } from './article-structure-checklist';

type EditScope = 'article' | 'selection';
type SmartMode = 'assistant' | 'edit' | 'outline' | 'chat';
interface EditorSelection {
  start: number;
  end: number;
  baseHtml: string;
  html: string;
}

const w = window as any;
const byId = (id: string) => document.getElementById(id);
const uiText = (text: string): string => w.modweebI18n?.translate?.(text) || text;

function captureSelection(): EditorSelection {
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  const baseHtml = editor?.value || '';
  const start = editor?.selectionStart ?? baseHtml.length;
  const end = editor?.selectionEnd ?? start;
  return { start, end, baseHtml, html: baseHtml.slice(start, end) };
}

function plainText(html: string): string {
  const parsed = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return (parsed.body.textContent || '').replace(/\s+/g, ' ').trim();
}

function cleanHtml(html: string): string {
  if (typeof w.modweebSanitizeHtml === 'function') return w.modweebSanitizeHtml(String(html || ''));
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,form,meta,link').forEach((node) => node.remove());
  doc.body.querySelectorAll('*').forEach((node) => {
    [...node.attributes].forEach((attribute) => {
      if (/^on/i.test(attribute.name) || (/^(href|src|xlink:href)$/i.test(attribute.name) && /^\s*javascript:/i.test(attribute.value))) {
        node.removeAttribute(attribute.name);
      }
    });
  });
  return doc.body.innerHTML;
}

function cleanPreviewHtml(html: string): string {
  const doc = new DOMParser().parseFromString(cleanHtml(String(html || '')), 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,form,meta,link,svg,video,audio,img,source,picture,button,input,textarea,select').forEach((node) => node.remove());
  doc.body.querySelectorAll('*').forEach((node) => {
    [...node.attributes].forEach((attribute) => {
      if (/^on/i.test(attribute.name) || /^(style|href|src|srcset|action|formaction|xlink:href)$/i.test(attribute.name)) node.removeAttribute(attribute.name);
    });
  });
  return doc.body.innerHTML;
}

function escapeText(text: string): string {
  if (typeof w.modweebEscapeHtml === 'function') return w.modweebEscapeHtml(String(text));
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));
}

function toParagraphHtml(text: string, blockContext: boolean): string {
  const pieces = String(text || '').trim().split(/\n\s*\n/).filter(Boolean);
  if (!pieces.length) return '';
  return pieces.map((piece) => {
    const safe = escapeText(piece).replace(/\n/g, '<br>');
    return blockContext ? `<p>${safe}</p>` : safe;
  }).join(blockContext ? '\n' : '<br>');
}

function parseJson(raw: string): any {
  const ai = w.modweebAI;
  const parsed = ai?.parseJSON?.(raw);
  if (parsed && typeof parsed === 'object') return parsed;
  const cleaned = String(raw || '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  return JSON.parse(cleaned);
}

function showMessage(message: string, duration = 3000): void {
  if (typeof w.modweebShowStatus === 'function') w.modweebShowStatus(message, duration);
}

type StructureActionMode = 'insert' | 'publish' | 'manual';
interface StructureChecklistAction {
  mode: StructureActionMode;
  baseHtml?: string;
  onContinue?: () => void;
}
let activeStructureReport: ArticleStructureReport | null = null;
let activeStructureAction: StructureChecklistAction | null = null;

function currentArticleHtml(): string {
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (editor) return editor.value;
  if (typeof w.generateFullHTML === 'function') return String(w.generateFullHTML() || '');
  return String(w.modweebArticleHTML || '');
}

function setSmartChatRequestStatus(state: 'idle' | 'busy' | 'success' | 'warning' | 'error', message: string): void {
  const status = byId('smartChatRequestStatus');
  if (!status) return;
  status.textContent = message;
  status.dataset.state = state;
  status.setAttribute('aria-busy', String(state === 'busy'));
}

function makeDiffSide(label: string, content: string, kind: 'before' | 'after'): HTMLElement {
  const side = document.createElement('section');
  side.className = `smart-diff-side ${kind}`;
  const heading = document.createElement('strong');
  heading.textContent = uiText(label);
  const visual = document.createElement('div');
  visual.className = 'smart-diff-render modweeb-preview-content';
  const safePreview = content.slice(0, 3200);
  visual.innerHTML = safePreview.trim() ? cleanPreviewHtml(safePreview) : `<span class="smart-diff-empty">${escapeText(uiText('لا يوجد محتوى في هذا الجانب'))}</span>`;
  if (content.length > 3200) {
    const more = document.createElement('span');
    more.className = 'smart-diff-truncated';
    more.textContent = uiText('المعاينة مقتطف مختصر من التغيير.');
    visual.appendChild(more);
  }
  const source = document.createElement('details');
  source.className = 'smart-diff-source';
  const sourceSummary = document.createElement('summary');
  sourceSummary.textContent = uiText('عرض HTML');
  const pre = document.createElement('pre');
  pre.textContent = content.trim() || uiText('لا يوجد محتوى في هذا الجانب');
  source.append(sourceSummary, pre);
  side.append(heading, visual, source);
  return side;
}

function renderDiffPairs(host: HTMLElement | null, pairs: Array<{ before: string; after: string }>, containerClass = 'smart-result-diff'): void {
  if (!host) return;
  host.replaceChildren();
  host.className = containerClass;
  if (!pairs.length) { host.hidden = true; return; }
  host.hidden = false;
  pairs.slice(0, 6).forEach((pair, index) => {
    const group = document.createElement('div');
    group.className = 'smart-diff-pair';
    const label = document.createElement('strong');
    label.className = 'smart-diff-change-label';
    label.textContent = pairs.length > 1 ? `${uiText('التغيير')} ${index + 1}` : uiText('مقارنة قبل وبعد');
    group.append(label, makeDiffSide('قبل', pair.before, 'before'), makeDiffSide('بعد', pair.after, 'after'));
    host.appendChild(group);
  });
}

function showArticleStructureChecklist(html: string, action: StructureChecklistAction | null = null): void {
  const report = inspectArticleStructure(html);
  activeStructureReport = report;
  activeStructureAction = action;
  const list = byId('articleStructureCheckList');
  const progress = byId('articleCheckProgress');
  const context = byId('articleCheckContext');
  const repair = byId('articleCheckRepairBtn') as HTMLButtonElement | null;
  const continueButton = byId('articleCheckContinueBtn') as HTMLButtonElement | null;
  const needsReview = report.missing + report.warning;
  if (progress) progress.textContent = w.modweebI18n?.getLanguage?.() === 'en'
    ? `${report.passed} of ${report.checks.length} items complete · ${needsReview} to review`
    : `${report.passed} من ${report.checks.length} عناصر مكتملة · ${needsReview} تحتاج مراجعة`;
  if (context) {
    const message = action?.mode === 'publish'
      ? 'فحص قبل النشر: يمكنك متابعة النشر بعد مراجعة النواقص، أو العودة لاقتراح إصلاح.'
      : action?.mode === 'insert'
        ? 'فحص نسخة المقال الناتجة قبل تطبيق التعديل؛ لن يُدرج شيء حتى تضغط متابعة.'
        : 'فحص للمقال الحالي. هذا التقرير لا يغيّر المحتوى.';
    context.textContent = uiText(message);
  }
  if (list) {
    list.replaceChildren();
    report.checks.forEach((check) => {
      const item = document.createElement('div');
      item.className = 'article-structure-check-item';
      item.dataset.state = check.state;
      item.setAttribute('role', 'listitem');
      const icon = document.createElement('span');
      icon.className = 'article-structure-check-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = check.state === 'pass' ? '✓' : check.state === 'warning' ? '!' : '×';
      const text = document.createElement('div');
      const label = document.createElement('strong');
      label.textContent = uiText(check.label);
      const detail = document.createElement('p');
      detail.textContent = uiText(check.detail);
      text.append(label, detail);
      item.append(icon, text);
      list.appendChild(item);
    });
  }
  if (repair) {
    repair.hidden = !report.hasIssues || action?.mode === 'insert';
    repair.disabled = false;
  }
  if (continueButton) {
    continueButton.hidden = !action?.onContinue;
    continueButton.textContent = action?.mode === 'publish' ? uiText('متابعة النشر') : action?.mode === 'insert' ? uiText('متابعة التطبيق') : uiText('متابعة');
  }
  w.openSheet?.('articleStructureCheckSheet');
}

function runArticleStructureChecklist(): void {
  showArticleStructureChecklist(currentArticleHtml());
}

function closeArticleStructureChecklist(): void {
  activeStructureAction = null;
  w.closeSheet?.('articleStructureCheckSheet');
}

function continueArticleChecklistAction(): void {
  const action = activeStructureAction;
  if (!action?.onContinue) { closeArticleStructureChecklist(); return; }
  if (action.baseHtml !== undefined && currentArticleHtml() !== action.baseHtml) {
    activeStructureAction = null;
    w.closeSheet?.('articleStructureCheckSheet');
    showMessage('تغيّر المقال بعد الفحص؛ لم يُطبّق التعديل ولم يبدأ النشر. أعد الفحص على النسخة الحالية.');
    showArticleStructureChecklist(currentArticleHtml());
    return;
  }
  activeStructureAction = null;
  w.closeSheet?.('articleStructureCheckSheet');
  action.onContinue();
}

function repairArticleStructure(): void {
  const report = activeStructureReport;
  if (!report || !report.hasIssues || activeStructureAction?.mode === 'insert') return;
  const prompt = buildStructureRepairPrompt(report);
  activeStructureAction = null;
  w.closeSheet?.('articleStructureCheckSheet');
  w.openSmartAssistant?.('chat');
  const input = byId('smartChatInput') as HTMLTextAreaElement | null;
  if (!input) { showMessage('تعذر فتح المحادثة؛ لم يتغير المقال.'); return; }
  input.value = prompt;
  setSmartChatRequestStatus('idle', 'تم تجهيز طلب إصلاح موضعي. سيعرض النموذج الرقع للمراجعة ولن يغيّر المقال تلقائياً.');
  void smartChatSend();
}

function renderSmartResult(text: string): void {
  const content = byId('smartResultContent');
  const preview = byId('smartResultPreview');
  const insert = byId('smartInsertBtn') as HTMLButtonElement | null;
  const copy = byId('smartCopyBtn') as HTMLButtonElement | null;
  if (content) content.textContent = text || 'لم يُرجع النموذج نتيجة.';
  if (preview) preview.style.display = 'block';
  const diff = byId('smartResultDiff');
  if (diff) { diff.replaceChildren(); diff.hidden = true; }
  if (insert) insert.style.display = 'inline-flex';
  if (copy) copy.style.display = 'inline-flex';
}

async function callAI(systemPrompt: string, userPrompt: string, options: Record<string, unknown> = {}): Promise<string> {
  if (!w.modweebAI?.call) throw new Error('خدمة الذكاء الاصطناعي غير مهيأة.');
  return await w.modweebAI.call({ systemPrompt, userPrompt, taskType: 'assistant', ...options });
}

function applyEditorHtml(nextHtml: string, cursor: number): void {
  if (typeof w.modweebCommitHTML === 'function') w.modweebCommitHTML(nextHtml, { save: true });
  else {
    const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
    if (editor) editor.value = nextHtml;
  }
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (editor) {
    const position = Math.max(0, Math.min(cursor, editor.value.length));
    editor.focus();
    editor.setSelectionRange(position, position);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function readOutlineDraft(): ArticleOutline | null {
  const draft = w._articleOutlineDraft as ArticleOutline | null;
  if (!draft) return null;
  draft.topic = (byId('articleOutlineTopic') as HTMLInputElement | null)?.value.trim().slice(0, 500) || '';
  draft.title = (byId('articleOutlineTitle') as HTMLInputElement | null)?.value.trim().slice(0, 180) || '';
  draft.mainKeyword = (byId('articleOutlineKeyword') as HTMLInputElement | null)?.value.trim().slice(0, 180) || '';
  const faqText = (byId('articleOutlineFaqQuestions') as HTMLTextAreaElement | null)?.value || '';
  draft.faqQuestions = faqText.split(/\r?\n/).map((question) => question.trim()).filter(Boolean);
  return draft;
}

function outlineField(labelText: string, control: HTMLInputElement | HTMLTextAreaElement, index: number, field: string): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'sheet-field';
  const label = document.createElement('label');
  control.id = `articleOutline-${field}-${index}`;
  control.dataset.outlineIndex = String(index);
  control.dataset.outlineField = field;
  label.htmlFor = control.id;
  label.textContent = labelText;
  wrapper.append(label, control);
  return wrapper;
}

function renderOutlineSections(): void {
  const host = byId('articleOutlineSections');
  const draft = w._articleOutlineDraft as ArticleOutline | null;
  if (!host || !draft) return;
  host.replaceChildren();
  const hasH3 = !!(byId('aiHasH3') as HTMLInputElement | null)?.checked;
  draft.sections.forEach((section, index) => {
    const card = document.createElement('section');
    card.className = 'article-outline-card';
    const cardHead = document.createElement('div');
    cardHead.className = 'article-outline-card-head';
    const cardLabel = document.createElement('span');
    cardLabel.textContent = `${uiText('القسم')} ${index + 1}`;
    const actions = document.createElement('div');
    actions.className = 'article-outline-card-actions';
    const makeAction = (action: string, text: string, aria: string, disabled = false) => {
      const button = document.createElement('button');
      button.type = 'button'; button.dataset.outlineAction = action; button.dataset.outlineIndex = String(index);
      button.textContent = text; button.setAttribute('aria-label', `${aria} ${index + 1}`); button.title = `${aria} ${index + 1}`;
      button.disabled = disabled;
      actions.appendChild(button);
    };
    makeAction('up', '↑', uiText('تحريك القسم لأعلى'), index === 0);
    makeAction('down', '↓', uiText('تحريك القسم لأسفل'), index === draft.sections.length - 1);
    makeAction('remove', '×', uiText('حذف القسم'), draft.sections.length <= 3);
    cardHead.append(cardLabel, actions);

    const heading = document.createElement('input');
    heading.type = 'text'; heading.value = section.heading; heading.maxLength = 140; heading.autocomplete = 'off';
    const purpose = document.createElement('textarea');
    purpose.value = section.purpose; purpose.maxLength = 320; purpose.rows = 2;
    const subheadings = document.createElement('textarea');
    subheadings.value = section.subheadings.join('\n'); subheadings.maxLength = 700; subheadings.rows = 2;
    const subheadingField = outlineField('عناوين H3 فرعية (اختياري)', subheadings, index, 'subheadings');
    subheadingField.hidden = !hasH3;
    card.append(cardHead, outlineField('عنوان H2', heading, index, 'heading'), outlineField('فائدة القسم للقارئ', purpose, index, 'purpose'), subheadingField);
    host.appendChild(card);
  });
}

function renderArticleOutline(outline: ArticleOutline): void {
  const result = byId('articleOutlineResult');
  const empty = byId('articleOutlineEmpty');
  const title = byId('articleOutlineTitle') as HTMLInputElement | null;
  const faq = byId('articleOutlineFaqQuestions') as HTMLTextAreaElement | null;
  if (result) result.hidden = false;
  if (empty) empty.hidden = true;
  if (title) title.value = outline.title;
  if (faq) faq.value = outline.faqQuestions.join('\n');
  renderOutlineSections();
  const insert = byId('smartInsertBtn'); if (insert) insert.style.display = 'inline-flex';
  const copy = byId('smartCopyBtn'); if (copy) copy.style.display = 'inline-flex';
}

async function runArticleOutline(): Promise<void> {
  const topic = (byId('articleOutlineTopic') as HTMLInputElement | null)?.value.trim() || '';
  const mainKeyword = (byId('articleOutlineKeyword') as HTMLInputElement | null)?.value.trim() || '';
  const button = byId('smartGenBtn') as HTMLButtonElement | null;
  const progress = byId('smartProgressBar');
  const empty = byId('articleOutlineEmpty');
  const result = byId('articleOutlineResult');
  const currentDraft = w._articleOutlineDraft as ArticleOutline | null;
  const previousOutline = currentDraft ? {
    ...(readOutlineDraft() as ArticleOutline),
    sections: currentDraft.sections.map((section) => ({ ...section, subheadings: [...section.subheadings] })),
    faqQuestions: [...currentDraft.faqQuestions],
  } : null;
  if (!topic) { showMessage('أدخل موضوع المقال أولاً لبناء المخطط.'); return; }
  if (button) { button.disabled = true; button.textContent = 'جارٍ اقتراح المخطط…'; }
  if (progress) {
    progress.style.display = 'block';
    const label = progress.querySelector('div');
    if (label) label.textContent = 'جاري إعداد مخطط المقال...';
  }
  if (empty) empty.hidden = !!previousOutline;
  if (result && !previousOutline) result.hidden = true;
  try {
    const request = w.modweebPrompts?.articleOutline?.({
      topic,
      mainKeyword,
      articleType: (byId('aiArticleType') as HTMLSelectElement | null)?.value || 'guide',
      size: (byId('aiSize') as HTMLSelectElement | null)?.value || 'md',
      language: (byId('aiLanguage') as HTMLSelectElement | null)?.value || 'ar',
      hasH3: !!(byId('aiHasH3') as HTMLInputElement | null)?.checked,
    });
    if (!request) throw new Error('قالب مخطط المقال غير متاح؛ أعد تحميل الأداة.');
    const raw = await callAI(request.systemPrompt, request.userPrompt, { maxTokens: 4500, jsonMode: true });
    const outline = normalizeArticleOutline(parseJson(raw), topic, mainKeyword);
    w._approvedArticleOutline = null;
    w._approvedArticleOutlineTitle = '';
    w._approvedArticleOutlinePrompt = '';
    w._articleOutlineDraft = outline;
    w._smartLastResult = { mode: 'outline' };
    w._smartLastHTML = '';
    renderArticleOutline(outline);
    showMessage('اكتمل المخطط. راجع ترتيب الأقسام وعدّل ما يلزم قبل اعتماده.');
  } catch (error) {
    if (previousOutline) {
      w._articleOutlineDraft = previousOutline;
      renderArticleOutline(previousOutline);
    } else if (empty) empty.hidden = false;
    showMessage(`${uiText('تعذر إعداد المخطط:')} ${error instanceof Error ? error.message : 'خطأ غير معروف'}`, 5000);
  } finally {
    if (progress) progress.style.display = 'none';
    if (button) { button.disabled = false; button.textContent = 'اقتراح مخطط'; }
  }
}

function applyArticleOutline(): void {
  const originalOutline = w._articleOutlineDraft as ArticleOutline | null;
  const currentTopic = (byId('articleOutlineTopic') as HTMLInputElement | null)?.value.trim() || '';
  const normalizeTopic = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  if (originalOutline && normalizeTopic(originalOutline.topic) !== normalizeTopic(currentTopic)) {
    showMessage('تغير موضوع المخطط؛ أنشئ اقتراحاً جديداً لهذا الموضوع قبل اعتماده.');
    return;
  }
  const outline = readOutlineDraft();
  if (!outline || !outline.topic || !outline.title) { showMessage('أدخل موضوعاً وعنواناً صالحين للمخطط.'); return; }
  if (outline.sections.length < 3) { showMessage('أبقِ ثلاثة أقسام رئيسية على الأقل قبل اعتماد المخطط.'); return; }
  if (outline.sections.some((section) => !section.heading)) { showMessage('أكمل عناوين جميع الأقسام قبل اعتماد المخطط.'); return; }
  const faqInput = byId('articleOutlineFaqQuestions') as HTMLTextAreaElement | null;
  const rawFaqCount = (faqInput?.value || '').split(/\r?\n/).map((question) => question.trim()).filter(Boolean).length;
  if (rawFaqCount > 5) { showMessage('أبقِ أسئلة FAQ بين أربعة وخمسة أسئلة.'); return; }
  if (outline.faqQuestions.length < 4) { showMessage('أضف أربعة أسئلة شائعة على الأقل قبل اعتماد المخطط.'); return; }
  const titleInput = byId('aiTopic') as HTMLInputElement | null;
  const keywordInput = byId('aiMainKeyword') as HTMLInputElement | null;
  if (titleInput) titleInput.value = outline.title;
  if (keywordInput) keywordInput.value = outline.mainKeyword;
  w._approvedArticleOutline = {
    ...outline,
    sections: outline.sections.map((section: ArticleOutlineSection) => ({ ...section, subheadings: [...section.subheadings] })),
    faqQuestions: [...outline.faqQuestions],
  };
  w._approvedArticleOutlineTitle = outline.title;
  w._approvedArticleOutlinePrompt = formatArticleOutlineInstruction(
    outline,
    !!(byId('aiHasH3') as HTMLInputElement | null)?.checked,
    (byId('aiLanguage') as HTMLSelectElement | null)?.value || 'ar',
  );
  showMessage('تم اعتماد المخطط؛ سيتبعه مولّد المقال عند إنشاء المقال بهذا العنوان.');
}

function handleOutlineSectionEvent(event: Event): void {
  const target = event.target as HTMLElement;
  const draft = w._articleOutlineDraft as ArticleOutline | null;
  if (!draft) return;
  if (event.type === 'input' && target.dataset.outlineIndex !== undefined) {
    const index = Number(target.dataset.outlineIndex);
    const section = draft.sections[index];
    if (!section) return;
    const value = (target as HTMLInputElement | HTMLTextAreaElement).value;
    if (target.dataset.outlineField === 'heading') section.heading = value.slice(0, 140);
    if (target.dataset.outlineField === 'purpose') section.purpose = value.slice(0, 320);
    if (target.dataset.outlineField === 'subheadings') section.subheadings = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 5);
    return;
  }
  if (event.type !== 'click') return;
  const button = target.closest<HTMLButtonElement>('[data-outline-action]');
  if (!button) return;
  const index = Number(button.dataset.outlineIndex);
  const action = button.dataset.outlineAction;
  if (action === 'remove' && draft.sections.length > 3) draft.sections.splice(index, 1);
  if (action === 'up' && index > 0) [draft.sections[index - 1], draft.sections[index]] = [draft.sections[index], draft.sections[index - 1]];
  if (action === 'down' && index < draft.sections.length - 1) [draft.sections[index + 1], draft.sections[index]] = [draft.sections[index], draft.sections[index + 1]];
  renderOutlineSections();
}

async function smartGenerate(): Promise<void> {
  const mode = (w._smartAssistantMode || 'assistant') as SmartMode;
  if (mode === 'outline') { await runArticleOutline(); return; }
  if (mode === 'chat') { showMessage('أرسل رسالتك من حقل المحادثة.'); return; }
  w._smartLastResult = null;
  w._smartLastHTML = '';
  const topic = (byId('smartContextTopic') as HTMLInputElement | null)?.value.trim() || '';
  const language = (byId('aiLanguage') as HTMLSelectElement | null)?.value || 'ar';
  const button = byId('smartGenBtn') as HTMLButtonElement | null;
  const progress = byId('smartProgressBar');
  const preview = byId('smartResultPreview');
  const insertButton = byId('smartInsertBtn') as HTMLButtonElement | null;
  const copyButton = byId('smartCopyBtn') as HTMLButtonElement | null;
  const requestBaseHtml = currentArticleHtml();
  const staleNotice = byId(mode === 'edit' ? 'smartEditStaleNotice' : 'smartAssistantStaleNotice') as HTMLElement | null;
  if (staleNotice) staleNotice.hidden = true;
  if (button) { button.disabled = true; button.textContent = mode === 'edit' ? 'جارٍ إعداد التعديل…' : 'جارٍ التوليد…'; }
  if (progress) progress.style.display = 'block';
  if (preview) preview.style.display = 'none';
  if (insertButton) insertButton.style.display = 'none';
  if (copyButton) copyButton.style.display = 'none';

  try {
    if (mode === 'edit') {
      const instruction = (byId('smartEditPrompt') as HTMLTextAreaElement | null)?.value.trim() || '';
      const scope = ((byId('smartEditScope') as HTMLSelectElement | null)?.value || 'article') as EditScope;
      const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
      if (!instruction) throw new Error('اكتب وصف التعديل المطلوب أولاً.');
      if (!editor) throw new Error('محرر المقال غير متاح.');
      const selection = (w._smartSelection || captureSelection()) as EditorSelection;
      const currentHtml = editor.value;
      let content = currentHtml;
      if (scope === 'selection') {
        if (selection.start === selection.end || !selection.html.trim()) throw new Error('حدد جزءاً من HTML قبل اختيار نطاق «النص المحدد».');
        if (currentHtml.slice(selection.start, selection.end) !== selection.html) throw new Error('تغير المقال منذ فتح المساعد؛ أغلقه وحدد الجزء من جديد.');
        content = selection.html;
      } else if (currentHtml.length > 30000) {
        throw new Error('المقال طويل جداً للتحرير الكامل الآمن. استخدم «النص المحدد فقط» لتجنب فقد أي جزء.');
      } else if (((byId('aiGenerationMode') as HTMLSelectElement | null)?.value || '') === 'manus' && currentHtml.length > 3200) {
        throw new Error('Manus Lite يقبل سياقاً قصيراً فقط؛ حدّد المقطع المطلوب واختر نطاق «النص المحدد»، أو بدّل إلى نموذج API من تبويب المفاتيح.');
      }
      const prompts = w.modweebPrompts;
      if (!prompts?.smartArticleEdit) throw new Error('قالب تحرير المقال غير متاح.');
      const request = prompts.smartArticleEdit({ prompt: instruction, topic, language, scope, content });
      const raw = await callAI(request.systemPrompt, request.userPrompt, { maxTokens: 6000, jsonMode: true });
      if (editor.value !== currentHtml) {
        const notice = byId('smartEditStaleNotice'); if (notice) notice.hidden = false;
        throw new Error('تغيّر المقال أثناء انتظار الرد؛ لم أعرض الرقعة القديمة. استخدم زر إعادة الإنشاء للنسخة الحالية.');
      }
      const result = parseJson(raw);
      if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.replacementHtml !== 'string') {
        throw new Error('صيغة رقعة التعديل غير صالحة. أعد المحاولة.');
      }
      if (!result.replacementHtml.trim() && !isExplicitDeletionRequest(instruction)) {
        throw new Error('أعاد النموذج محتوى فارغاً دون طلب حذف صريح؛ لم يُطبّق أي تغيير.');
      }
      if (scope === 'selection') {
        const replacementHtml = cleanHtml(result.replacementHtml);
        w._smartLastResult = { mode: 'edit', scope, baseHtml: currentHtml, start: selection.start, end: selection.end, originalHtml: selection.html, replacementHtml };
        w._smartLastHTML = replacementHtml;
        renderSmartResult(`المقطع المحدد:\n${selection.html}\n\nالتعديل المقترح:\n${replacementHtml || '(سيُحذف المقطع المحدد)'}`);
        renderDiffPairs(byId('smartResultDiff'), [{ before: selection.html, after: replacementHtml }]);
      } else {
        const findHtml = String(result.findHtml || '').trim();
        const replacementHtml = cleanHtml(result.replacementHtml);
        if (!findHtml) throw new Error('لم يُرجع النموذج رقعة تعديل مكتملة.');
        const hits = currentHtml.split(findHtml).length - 1;
        if (hits !== 1) throw new Error(hits === 0 ? 'المقتطف المقترح لا يطابق HTML الحالي حرفياً. أعد المحاولة أو حدد المقطع.' : 'المقتطف يتكرر في المقال؛ استخدم تحديداً أدق لتجنب تعديل الموضع الخطأ.');
        w._smartLastResult = { mode: 'edit', scope, baseHtml: currentHtml, findHtml, replacementHtml };
        w._smartLastHTML = replacementHtml;
        renderSmartResult(`المقتطف الذي سيُستبدل:\n${findHtml}\n\nالتعديل المقترح:\n${replacementHtml || '(سيُحذف هذا المقتطف)'}`);
        renderDiffPairs(byId('smartResultDiff'), [{ before: findHtml, after: replacementHtml }]);
      }
      const insert = byId('smartInsertBtn');
      if (insert) insert.textContent = 'تطبيق التعديل';
      showMessage('اكتمل الاقتراح. راجعه قبل التطبيق.');
      return;
    }

    const prompt = (byId('smartPromptInput') as HTMLTextAreaElement | null)?.value.trim() || '';
    if (!prompt) throw new Error('اكتب أمراً أولاً.');
    const format = w._smartFormat || 'html';
    const request = w.modweebPrompts.smartAssistant({ prompt, topic, language, format });
    const raw = await callAI(request.systemPrompt, request.userPrompt, { maxTokens: 3000 });
    if (currentArticleHtml() !== requestBaseHtml) {
      const notice = byId('smartAssistantStaleNotice'); if (notice) notice.hidden = false;
      throw new Error('تغيّر المقال أثناء انتظار الرد؛ لم تُعرض نتيجة مبنية على النسخة القديمة. استخدم زر إعادة التوليد.');
    }
    const cleaned = String(raw || '').replace(/^\s*```(?:html|text)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
    w._smartLastResult = { mode: 'assistant', html: cleaned };
    w._smartLastHTML = cleaned;
    renderSmartResult(cleaned || '(لا نتيجة)');
    showMessage('تم التوليد. راجع النتيجة قبل إدراجها.');
  } catch (error) {
    showMessage(`تعذر إكمال الطلب: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`, 5000);
  } finally {
    if (progress) progress.style.display = 'none';
    if (button) { button.disabled = false; button.textContent = mode === 'edit' ? 'إنشاء التعديل' : 'توليد'; }
  }
}

function regenerateSmartRequestOnCurrentArticle(): void {
  const mode = (w._smartAssistantMode || 'assistant') as SmartMode;
  if (mode === 'chat' || mode === 'outline') return;
  w._smartSelection = captureSelection();
  const assistantNotice = byId('smartAssistantStaleNotice'); if (assistantNotice) assistantNotice.hidden = true;
  const editNotice = byId('smartEditStaleNotice'); if (editNotice) editNotice.hidden = true;
  void smartGenerate();
}

type ChatMessage = { role: 'user' | 'assistant'; text: string; pendingHtml?: string; pendingPreview?: string; diffPairs?: Array<{ before: string; after: string }>; applied?: boolean; baseHtml?: string; stale?: boolean; requestText?: string; sources?: Array<{ title: string; url: string }> };
type SmartChatAttachment = { name: string; mimeType: string; size: number; text?: string; dataUrl?: string; previewUrl?: string };
let smartChatHistory: ChatMessage[] = [];
let smartChatBusy = false;
let smartChatAttachments: SmartChatAttachment[] = [];
let smartChatGeneratedImage = '';
const MAX_SMART_CHAT_MESSAGES = 40;

function addSmartChatMessage(message: ChatMessage): void {
  smartChatHistory.push(message);
  if (smartChatHistory.length > MAX_SMART_CHAT_MESSAGES) smartChatHistory.splice(0, smartChatHistory.length - MAX_SMART_CHAT_MESSAGES);
}

function previewArticlePatch(operations: ArticlePatchOperation[]): string {
  const labels: Record<ArticlePatchOperation['op'], string> = {
    replace: 'استبدال', delete: 'حذف', insertBefore: 'إضافة قبل المقتطف', insertAfter: 'إضافة بعد المقتطف', prepend: 'إضافة في بداية المقال', append: 'إضافة في نهاية المقال',
  };
  const excerpt = (value: string | undefined) => {
    if (!value) return '(لا يوجد)';
    return value.length > 1200 ? `${value.slice(0, 1200)}\n… (عُرض جزء من المقتطف)` : value;
  };
  return operations.map((operation, index) => {
    const lines = [`التغيير ${index + 1}: ${labels[operation.op]}`];
    if ('targetHtml' in operation) lines.push('الموضع المستهدف:', excerpt(operation.targetHtml));
    if (operation.op === 'replace') lines.push('البديل:', excerpt(operation.replacementHtml));
    else if (operation.op === 'insertBefore' || operation.op === 'insertAfter' || operation.op === 'append' || operation.op === 'prepend') lines.push('المحتوى المضاف:', excerpt(operation.html));
    else if (operation.op === 'delete') lines.push('المحتوى المقترح حذفه:', excerpt(operation.targetHtml));
    return lines.join('\n');
  }).join('\n\n');
}

function previewArticlePatchPairs(operations: ArticlePatchOperation[]): Array<{ before: string; after: string }> {
  return operations.map((operation) => {
    if (operation.op === 'replace') return { before: operation.targetHtml, after: operation.replacementHtml };
    if (operation.op === 'delete') return { before: operation.targetHtml, after: '' };
    if (operation.op === 'insertBefore') return { before: operation.targetHtml, after: `${operation.html}\n${operation.targetHtml}` };
    if (operation.op === 'insertAfter') return { before: operation.targetHtml, after: `${operation.targetHtml}\n${operation.html}` };
    return { before: '', after: operation.html };
  });
}

function renderSmartChat(): void {
  const host = byId('smartChatMessages');
  if (!host) return;
  host.innerHTML = '';
  if (!smartChatHistory.length) {
    const empty = document.createElement('div');
    empty.className = 'smart-chat-empty';
    empty.id = 'smartChatEmpty';
    empty.textContent = 'لا توجد رسائل بعد. ابدأ بسؤال مثل: «أضف قسم مقارنة بعد القسم الثالث» أو «احذف قسم الأسعار».';
    host.appendChild(empty);
    return;
  }
  smartChatHistory.forEach((message, index) => {
    const row = document.createElement('div');
    row.className = `smart-chat-msg ${message.role}`;
    const bubble = document.createElement('div');
    bubble.className = 'smart-chat-bubble';
    bubble.textContent = message.text;
    row.appendChild(bubble);
    if (message.sources?.length) {
      const sources = document.createElement('nav');
      sources.className = 'smart-chat-sources';
      sources.setAttribute('aria-label', uiText('مصادر البحث'));
      message.sources.forEach((source, sourceIndex) => {
        let url: URL;
        try { url = new URL(source.url); } catch { return; }
        if (url.protocol !== 'https:') return;
        const link = document.createElement('a');
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = `${sourceIndex + 1}. ${source.title || url.hostname}`;
        sources.appendChild(link);
      });
      if (sources.childElementCount) row.appendChild(sources);
    }
    if (message.pendingHtml !== undefined) {
      if (message.pendingPreview) {
        const preview = document.createElement('details');
        preview.className = 'smart-chat-change-preview';
        const summary = document.createElement('summary');
        summary.textContent = 'معاينة مرئية قبل / بعد';
        const pairs = document.createElement('div');
        renderDiffPairs(pairs, message.diffPairs || [], 'smart-before-after');
        const rawDetails = document.createElement('details');
        const rawSummary = document.createElement('summary');
        rawSummary.textContent = 'تفاصيل الرقع النصية';
        const code = document.createElement('pre');
        code.textContent = message.pendingPreview;
        rawDetails.append(rawSummary, code);
        preview.append(summary, pairs, rawDetails);
        row.appendChild(preview);
      }
      const actions = document.createElement('div');
      actions.className = 'smart-chat-msg-actions';
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'modweeb-gen-btn primary smart-chat-apply';
      apply.textContent = 'تطبيق على المقال';
      apply.addEventListener('click', () => smartChatApply(index));
      actions.appendChild(apply);
      row.appendChild(actions);
    } else if (message.stale) {
      const stale = document.createElement('div');
      stale.className = 'smart-chat-stale';
      stale.textContent = 'اقتراح قديم؛ لم يُطبّق. أعد إنشاؤه على النسخة الحالية قبل مراجعته.';
      const actions = document.createElement('div');
      actions.className = 'smart-chat-msg-actions';
      const regenerate = document.createElement('button');
      regenerate.type = 'button';
      regenerate.className = 'modweeb-gen-btn secondary smart-chat-apply';
      regenerate.textContent = 'إعادة الإنشاء على المقال الحالي';
      regenerate.disabled = !message.requestText || smartChatBusy;
      regenerate.addEventListener('click', () => smartChatRecreate(index));
      actions.appendChild(regenerate);
      row.append(stale, actions);
    } else if (message.role === 'assistant' && message.applied) {
      const done = document.createElement('div');
      done.className = 'smart-chat-applied';
      done.textContent = 'تم تطبيق هذا التعديل على المقال.';
      row.appendChild(done);
    }
    host.appendChild(row);
  });
  host.scrollTop = host.scrollHeight;
}

function smartChatRecreate(index: number): void {
  const message = smartChatHistory[index];
  if (!message?.stale || !message.requestText) return;
  const input = byId('smartChatInput') as HTMLTextAreaElement | null;
  if (!input) return;
  input.value = message.requestText;
  setSmartChatRequestStatus('idle', 'سيُعاد إرسال الطلب مع HTML المقال الحالي؛ الاقتراح السابق سيبقى غير مطبق.');
  void smartChatSend();
}

function renderSmartChatQuickActions(): void {
  const host = byId('smartChatQuickActions');
  if (!host) return;
  if ((byId('smartChatPanel') as HTMLElement | null)?.hidden) return;
  host.replaceChildren();
  const report = inspectArticleStructure(currentArticleHtml());
  const check = (id: string) => report.checks.find((item) => item.id === id);
  const selection = captureSelection();
  const actions: Array<{ label: string; prompt?: string; checklist?: boolean }> = [];
  if (selection.html.trim()) actions.push({ label: 'حرّر التحديد الحالي', prompt: 'حسّن النص المحدد مع الحفاظ على معناه وسياقه وبنية HTML، وأعد رقعة موضعية فقط.' });
  if (check('faq')?.state !== 'pass') actions.push({ label: 'أكمل FAQ', prompt: check('faq')?.repairInstruction });
  if (check('accordions')?.state !== 'pass') actions.push({ label: 'أكمل الأكورديونات', prompt: check('accordions')?.repairInstruction });
  if (check('conclusion')?.state !== 'pass') actions.push({ label: 'أضف خاتمة', prompt: check('conclusion')?.repairInstruction });
  actions.push({ label: 'فحص بنية المقال', checklist: true });
  actions.forEach((action) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = uiText(action.label);
    button.addEventListener('click', () => {
      if (action.checklist) { runArticleStructureChecklist(); return; }
      const input = byId('smartChatInput') as HTMLTextAreaElement | null;
      if (!input || !action.prompt) return;
      input.value = action.prompt;
      input.focus();
      setSmartChatRequestStatus('idle', 'تم تجهيز اختصار مناسب لحالة المقال؛ راجع الطلب قبل إرساله.');
    });
    host.appendChild(button);
  });
}

function fileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('تعذرت قراءة ملف الصورة.'));
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('صيغة الصورة غير صالحة.'));
    reader.readAsDataURL(file);
  });
}

function renderSmartChatAttachments(): void {
  const host = byId('smartChatAttachments');
  if (!host) return;
  host.replaceChildren();
  smartChatAttachments.forEach((attachment, index) => {
    const chip = document.createElement('span');
    chip.className = 'smart-chat-attachment';
    chip.textContent = `${attachment.name} · ${attachment.mimeType.startsWith('image/') ? 'صورة' : 'ملف نصي'}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `إزالة المرفق ${attachment.name}`);
    remove.addEventListener('click', () => {
      const removed = smartChatAttachments.splice(index, 1)[0];
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      renderSmartChatAttachments();
    });
    chip.appendChild(remove);
    host.appendChild(chip);
  });
}

async function addSmartChatAttachments(files: FileList | File[]): Promise<void> {
  const selected = Array.from(files);
  const textFiles = smartChatAttachments.filter((file) => !file.mimeType.startsWith('image/'));
  const imageFiles = smartChatAttachments.filter((file) => file.mimeType.startsWith('image/'));
  const textExt = /\.(txt|md|csv|json|html|xml)$/i;
  const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
  let usedText = textFiles.reduce((sum, file) => sum + (file.text?.length || 0), 0);
  let usedImages = imageFiles.reduce((sum, file) => sum + file.size, 0);
  for (const file of selected) {
    const isImage = imageTypes.has(file.type.toLowerCase());
    if (isImage) {
      if (imageFiles.length >= 3 || usedImages + file.size > 10 * 1024 * 1024 || file.size > 5 * 1024 * 1024) {
        showMessage('حد الصور 3 ملفات، و5MB للصورة الواحدة، و10MB إجمالاً.');
        continue;
      }
      try {
        const dataUrl = await fileAsDataUrl(file);
        const previewUrl = URL.createObjectURL(file);
        smartChatAttachments.push({ name: file.name.slice(0, 180), mimeType: file.type, size: file.size, dataUrl, previewUrl });
        imageFiles.push({ name: file.name, mimeType: file.type, size: file.size });
        usedImages += file.size;
      } catch (error) { showMessage(error instanceof Error ? error.message : 'تعذرت قراءة الصورة.'); }
      continue;
    }
    if (!textExt.test(file.name)) {
      showMessage(`نوع الملف غير مدعوم: ${file.name}. أرفق ملفاً نصياً أو صورة PNG/JPEG/WebP.`);
      continue;
    }
    if (textFiles.length >= 5 || file.size > 1024 * 1024) {
      showMessage('حد الملفات النصية 5 ملفات وبحجم لا يتجاوز 1MB للملف.');
      continue;
    }
    try {
      const remaining = 24000 - usedText;
      if (remaining <= 0) { showMessage('وصلت نصوص الملفات إلى حد 24,000 حرف.'); continue; }
      const content = (await file.text()).slice(0, remaining);
      smartChatAttachments.push({ name: file.name.slice(0, 180), mimeType: file.type || 'text/plain', size: file.size, text: content });
      textFiles.push({ name: file.name, mimeType: file.type || 'text/plain', size: file.size, text: content });
      usedText += content.length;
      if (content.length < file.size && usedText >= 24000) showMessage('تم تقليص نص المرفقات إلى الحد الأقصى 24,000 حرف.');
    } catch { showMessage(`تعذرت قراءة الملف ${file.name}.`); }
  }
  renderSmartChatAttachments();
}

function updateSmartChatCapabilities(): void {
  const capability = w.modweebAI?.getSmartChatCapabilities?.() || { webSearch: false, vision: false, deepReasoning: false };
  const manusMode = w.modweebAI?.getGenerationMode?.() === 'manus';
  const search = byId('smartChatWebSearch') as HTMLInputElement | null;
  const searchRow = search?.closest('.smart-chat-search-row') as HTMLElement | null;
  const capabilityStatus = byId('smartChatCapabilityStatus');
  const imageCount = smartChatAttachments.filter((item) => item.mimeType.startsWith('image/')).length;
  if (search) {
    search.disabled = !capability.webSearch;
    if (!capability.webSearch) search.checked = false;
  }
  if (capabilityStatus) capabilityStatus.textContent = manusMode
    ? uiText('يمكن إرفاق الصور وطلب بحث الويب عبر Manus؛ تختلف إتاحة البحث والمصادر حسب المهمة. مستوى التحليل توجيه بالتعليمات وليس نمط استدلال متقدم مضمونًا.')
    : capability.webSearch
    ? (capability.deepReasoning
      ? (capability.vision ? uiText('نموذج OpenAI المحدد يدعم البحث الموثق والاستدلال المتقدم؛ دعم الصور يختلف حسب النموذج.') : uiText('نموذج OpenAI المحدد يدعم البحث والاستدلال؛ أرفق الصور فقط إذا كان النموذج يدعم الرؤية.'))
      : uiText('يتوافق النموذج المحدد مع البحث الموثق. عمق التحليل الإضافي موجّه بالتعليمات لهذا النموذج.'))
    : capability.vision
      ? uiText('النموذج المحدد يدعم إدخال الصور. البحث الموثق غير متاح لهذا النموذج عبر Responses API.')
      : uiText('دعم البحث الموثق والاستدلال وإدخال الصور يتحدد بحسب النموذج؛ البحث اليدوي لا يدمج النتائج تلقائياً.');
  if (searchRow) searchRow.dataset.searchSupported = String(capability.webSearch);
  if (imageCount && !capability.vision && capabilityStatus) capabilityStatus.textContent += ` ${uiText('الصور المرفقة باقية في قائمة الانتظار؛ اختر نموذج OpenAI يدعم الرؤية في وضع API أو أزل الصور.')}`;
  const depthHint = byId('smartChatDepthHint');
  if (depthHint) depthHint.textContent = capability.deepReasoning
    ? uiText('نموذج OpenAI الحالي يدعم خيار الاستدلال المتقدم.')
    : uiText('يُوجّه المستوى التحليل عبر التعليمات؛ الاستدلال المتقدم متاح فقط للنماذج التي تدعمه.');
}

function openManualSmartChatSearch(): void {
  const query = (byId('smartChatInput') as HTMLTextAreaElement | null)?.value.trim()
    || (byId('smartContextTopic') as HTMLInputElement | null)?.value.trim()
    || (byId('aiTopic') as HTMLInputElement | null)?.value.trim();
  if (!query) { showMessage('اكتب سؤالاً أو موضوعاً للبحث أولاً.'); return; }
  const opened = window.open(`https://www.google.com/search?q=${encodeURIComponent(query)}`, '_blank', 'noopener,noreferrer');
  if (!opened) showMessage('تعذر فتح البحث؛ اسمح بالنوافذ المنبثقة ثم أعد المحاولة.');
  else showMessage('فُتح البحث يدوياً. انسخ المعلومات الموثوقة إلى المحادثة عند الحاجة؛ النتائج لا تُضاف تلقائياً.');
}

async function generateSmartChatImage(): Promise<void> {
  const input = byId('smartChatImagePrompt') as HTMLTextAreaElement | null;
  const button = byId('smartChatGenerateImageBtn') as HTMLButtonElement | null;
  const status = byId('smartChatImageStatus');
  const preview = byId('smartChatImagePreview');
  const prompt = input?.value.trim() || (byId('smartContextTopic') as HTMLInputElement | null)?.value.trim() || '';
  if (!prompt) { showMessage('اكتب وصفاً للصورة أولاً.'); return; }
  if (button) { button.disabled = true; button.textContent = 'جارٍ إنشاء المعاينة…'; }
  if (status) status.textContent = 'تُرسل فكرة الصورة إلى خدمة Puter؛ قد تتطلب الخدمة حساباً أو رصيداً. لن تُدرج الصورة قبل تأكيدك.';
  if (preview) { preview.hidden = true; preview.replaceChildren(); }
  try {
    if (typeof w.modweebGenerateImagePreview !== 'function') throw new Error('خدمة إنشاء الصور غير متاحة.');
    smartChatGeneratedImage = await w.modweebGenerateImagePreview(prompt);
    if (!preview) return;
    const image = document.createElement('img');
    image.src = smartChatGeneratedImage;
    image.alt = prompt.slice(0, 240);
    image.loading = 'lazy';
    const insert = document.createElement('button');
    insert.type = 'button';
    insert.className = 'modweeb-gen-btn primary';
    insert.textContent = 'إدراج الصورة في المقال';
    insert.addEventListener('click', () => {
      try {
        w.modweebInsertGeneratedImage?.(smartChatGeneratedImage, prompt);
        if (status) status.textContent = smartChatGeneratedImage.startsWith('data:image/') ? 'أُدرجت الصورة بعد موافقتك؛ احتفظ بنسخة احتياطية.' : 'أُدرجت الصورة؛ تحقق من بقاء رابطها صالحاً قبل النشر.';
        preview.hidden = true;
        showMessage('أُدرجت الصورة في المقال.');
      } catch (error) { if (status) status.textContent = error instanceof Error ? error.message : 'تعذر إدراج الصورة.'; }
    });
    preview.append(image, insert);
    preview.hidden = false;
    if (status) status.textContent = 'المعاينة جاهزة. لن يُضاف شيء إلى المقال حتى تضغط «إدراج الصورة في المقال». روابط الصور قد تكون مؤقتة.';
  } catch (error) {
    if (status) status.textContent = `تعذر إنشاء الصورة: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`;
  } finally {
    if (button) { button.disabled = false; button.textContent = 'إنشاء معاينة صورة'; }
  }
}

function toggleSmartChatFullscreen(): void {
  const sheet = byId('smartAssistantSheet');
  const button = byId('smartChatFullscreenBtn');
  if (!sheet || !button) return;
  const fullscreen = sheet.classList.toggle('is-fullscreen');
  button.setAttribute('aria-pressed', String(fullscreen));
  button.setAttribute('aria-label', uiText(fullscreen ? 'العودة إلى حجم نافذة المساعد' : 'توسيع المحادثة إلى ملء الشاشة'));
  button.title = uiText(fullscreen ? 'تصغير النافذة' : 'ملء الشاشة');
  if (fullscreen) (byId('smartChatInput') as HTMLTextAreaElement | null)?.focus({ preventScroll: true });
}

async function smartChatSend(): Promise<void> {
  const input = byId('smartChatInput') as HTMLTextAreaElement | null;
  const sendButton = byId('smartChatSendBtn') as HTMLButtonElement | null;
  const clearButton = byId('smartChatClearBtn') as HTMLButtonElement | null;
  const attachButton = byId('smartChatAttachBtn') as HTMLButtonElement | null;
  if (smartChatBusy) { showMessage('هناك طلب جارٍ بالفعل؛ انتظر اكتماله قبل إرسال طلب آخر.'); return; }
  const text = input?.value.trim() || '';
  if (!text) { showMessage('اكتب رسالتك أولاً.'); return; }
  const capability = w.modweebAI?.getSmartChatCapabilities?.() || { webSearch: false, vision: false };
  const imageAttachments = smartChatAttachments.filter((item) => item.mimeType.startsWith('image/'));
  if (imageAttachments.length && !capability.vision) { showMessage(uiText('الصور لا تُرسل إلا إلى نموذج OpenAI متوافق يدعم الرؤية في وضع API. اختر هذا النموذج أو أزل الصور.')); return; }
  const webSearch = !!(byId('smartChatWebSearch') as HTMLInputElement | null)?.checked;
  if (webSearch && !capability.webSearch) { showMessage(uiText('البحث الموثق يتطلب نموذج OpenAI متوافقاً في وضع API؛ استخدم البحث اليدوي أو اختر نموذجاً آخر.')); return; }
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (!editor) { showMessage('محرر المقال غير متاح.'); return; }
  const baseHtml = editor.value;
  if (baseHtml.length > 60000) { showMessage('المقال طويل جداً للمحادثة الكاملة؛ استخدم «تعديل المقال» مع تحديد مقطع.', 6000); return; }
  if (input) input.value = '';
  smartChatBusy = true;
  setSmartChatRequestStatus('busy', 'يُجهّز الطلب مع نسخة المقال الحالية…');
  const attachmentNames = smartChatAttachments.map((item) => item.name);
  addSmartChatMessage({ role: 'user', text: attachmentNames.length ? `${text}\n\nالمرفقات: ${attachmentNames.join('، ')}` : text });
  renderSmartChat();
  if (sendButton) { sendButton.disabled = true; sendButton.textContent = 'جارٍ الرد…'; }
  if (clearButton) clearButton.disabled = true;
  if (attachButton) attachButton.disabled = true;
  let requestCompleted = false;
  try {
    const topic = (byId('smartContextTopic') as HTMLInputElement | null)?.value.trim() || '';
    const language = (byId('aiLanguage') as HTMLSelectElement | null)?.value || 'ar';
    const history = smartChatHistory.slice(-11, -1).filter((message) => !message.stale).map(({ role, text: messageText }) => ({ role, text: messageText }));
    const customInstructions = (byId('smartChatCustomInstructions') as HTMLTextAreaElement | null)?.value.trim() || '';
    const analysisDepth = ((byId('smartChatAnalysisDepth') as HTMLSelectElement | null)?.value || 'balanced') as 'balanced' | 'deep';
    const attachedText = smartChatAttachments.filter((item) => item.text !== undefined).map((item) => `--- ${item.name} ---\n${item.text}`).join('\n\n').slice(0, 24000);
    const providerSelect = byId('aiagentActiveProviderSelect') as HTMLSelectElement | null;
    const modeSelect = byId('aiGenerationMode') as HTMLSelectElement | null;
    const mode = modeSelect?.value || '';
    const promptInput = {
      language, topic, request: text, currentHtml: baseHtml, history, customInstructions, analysisDepth, webSearch,
      attachmentsText: attachedText,
      attachmentImages: imageAttachments.map(({ name, mimeType }) => ({ name, mimeType })),
    };
    /* Manus Lite caps the prompt at roughly 5,000 tokens, so it receives a heading outline instead of the full article. */
    const { systemPrompt, userPrompt } = mode === 'manus'
      ? buildManusChatPrompts(promptInput)
      : buildSmartChatPrompts(promptInput);
    const modeModel = mode === 'puter'
      ? (byId('aiPuterModel') as HTMLSelectElement | null)?.selectedOptions[0]?.textContent
      : mode === 'worker'
        ? (byId('aiWorkerModelSelect') as HTMLSelectElement | null)?.selectedOptions[0]?.textContent
        : '';
    const provider = mode === 'manus' ? 'Manus Lite' : modeModel?.trim() || providerSelect?.selectedOptions[0]?.textContent?.trim() || 'المزود المتصل';
    setSmartChatRequestStatus('busy', webSearch
      ? `جارٍ إرسال الطلب إلى ${provider} مع البحث على الويب… ستظهر المصادر ولن يُطبّق أي تعديل تلقائياً.`
      : `جارٍ إرسال الطلب إلى ${provider}… لن يُطبّق أي تعديل تلقائياً.`);
    const chatResponse = typeof w.modweebAI?.callSmartChat === 'function'
      ? await w.modweebAI.callSmartChat({ systemPrompt, userPrompt, maxTokens: 16000, jsonMode: true, taskType: 'assistant', webSearch, analysisDepth, images: imageAttachments.map(({ dataUrl, name, mimeType }) => ({ dataUrl, name, mimeType })) })
      : { text: await callAI(systemPrompt, userPrompt, { maxTokens: 16000, jsonMode: true }), sources: [] };
    setSmartChatRequestStatus('busy', 'وصل الرد؛ جارٍ التحقق من صيغة الرقع ومواقعها…');
    const result = validateSmartChatResponse({ ...parseJson(chatResponse.text), sources: chatResponse.sources || [] });
    const reply = result.reply;
    const missingSourcesWarning = hasMissingWebSources(webSearch, result.sources)
      ? uiText('تم تفعيل البحث، لكن الاستجابة لم تُرجع روابط مصادر HTTPS للتحقق منها. لا تعتبر المعلومات موثقة حتى تتحقق منها يدوياً.')
      : '';
    const operations = normalizeArticlePatchOperations(result.operations, cleanHtml);
    const hasOperations = operations.length > 0;
    const patch = hasOperations ? applyArticlePatchOperations(baseHtml, operations) : null;
    const nextHtml = patch?.html;
    const pending = hasOperations && nextHtml !== undefined && nextHtml !== baseHtml;
    const fallbackReply = pending ? 'أعددت التعديلات المطلوبة. افتح المعاينة لمراجعة الرقع، ثم اختر تطبيقها.' : 'لم تُقترح رقع تغيّر المقال؛ إن كان طلبك تعديلاً، أعد صياغته أو حدّد موضعاً أدق.';
    const changedWhileWaiting = editor.value !== baseHtml;
    if (pending && changedWhileWaiting) {
      addSmartChatMessage({
        role: 'assistant',
        text: `${reply ? `${reply}\n\n` : ''}تغيّر المقال أثناء انتظار الرد؛ لم أجهّز الرقع القديمة للتطبيق. أعد إنشاء الاقتراح على النسخة الحالية.${missingSourcesWarning ? `\n\n${missingSourcesWarning}` : ''}`,
        stale: true,
        requestText: text,
        sources: result.sources,
      });
      setSmartChatRequestStatus('warning', `وصل الرد، لكن المقال تغيّر أثناء الانتظار؛ استُبعدت الرقع القديمة. استخدم «إعادة الإنشاء على المقال الحالي».${missingSourcesWarning ? ` ${missingSourcesWarning}` : ''}`);
    } else {
      addSmartChatMessage({
        role: 'assistant',
        text: `${pending ? (reply || fallbackReply) : (reply ? `${reply}\n\nلم تُرفق استجابة النموذج أي رقع، لذلك لم يتغير المقال.` : fallbackReply)}${missingSourcesWarning ? `\n\n${missingSourcesWarning}` : ''}`,
        sources: result.sources,
        ...(pending ? { pendingHtml: nextHtml, pendingPreview: previewArticlePatch(operations), diffPairs: previewArticlePatchPairs(operations), baseHtml, requestText: text } : {}),
      });
      setSmartChatRequestStatus(missingSourcesWarning ? 'warning' : 'success', `${pending
        ? `اكتمل الرد وفُحصت ${operations.length} رقعة. راجع المقارنة قبل/بعد ثم اختر تطبيقها.`
        : 'اكتمل الرد دون رقع قابلة للتطبيق؛ المقال لم يتغير.'}${missingSourcesWarning ? ` ${missingSourcesWarning}` : ''}`);
    }
    requestCompleted = true;
    renderSmartChat();
  } catch (error) {
    addSmartChatMessage({ role: 'assistant', text: `تعذر إكمال الطلب: ${error instanceof Error ? error.message : 'خطأ غير معروف'}` });
    setSmartChatRequestStatus('error', `فشل الطلب: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`);
    renderSmartChat();
  } finally {
    smartChatBusy = false;
    if (requestCompleted) {
      smartChatAttachments.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
      smartChatAttachments = [];
      renderSmartChatAttachments();
    }
    if (sendButton) { sendButton.disabled = false; sendButton.textContent = 'إرسال'; }
    if (clearButton) clearButton.disabled = false;
    if (attachButton) attachButton.disabled = false;
    renderSmartChat();
  }
}

function smartChatApply(index: number): void {
  const message = smartChatHistory[index];
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (message?.pendingHtml === undefined || !editor) return;
  if (editor.value !== message.baseHtml) {
    message.stale = true; message.pendingHtml = undefined; message.pendingPreview = undefined; message.diffPairs = undefined;
    renderSmartChat();
    setSmartChatRequestStatus('warning', 'تغيّر المقال منذ إعداد الرقع؛ لم يُطبق شيء. أعد إنشاء الاقتراح على النسخة الحالية.');
    showMessage('تغيّر المقال منذ اقتراح التعديل؛ استخدم زر إعادة الإنشاء الظاهر في المحادثة.');
    return;
  }
  const baseHtml = message.baseHtml;
  const nextHtml = message.pendingHtml;
  showArticleStructureChecklist(nextHtml, {
    mode: 'insert', baseHtml,
    onContinue: () => {
      if (editor.value !== baseHtml) {
        message.stale = true; message.pendingHtml = undefined; message.pendingPreview = undefined; message.diffPairs = undefined;
        renderSmartChat();
        setSmartChatRequestStatus('warning', 'تغيّر المقال بعد المراجعة؛ لم تُطبق الرقعة. أعد إنشاء الاقتراح.');
        return;
      }
      applyEditorHtml(nextHtml, nextHtml.length);
      message.pendingHtml = undefined; message.pendingPreview = undefined; message.diffPairs = undefined; message.applied = true;
      renderSmartChat();
      setSmartChatRequestStatus('success', 'تم تطبيق الرقعة التي راجعتها وحُفظت في سجل التراجع.');
      showMessage('تم تطبيق تعديل المحادثة على المقال وحفظه في سجل التراجع.');
    },
  });
}

function smartChatClear(): void {
  if (smartChatBusy) { showMessage('انتظر اكتمال الرد قبل مسح المحادثة.'); return; }
  smartChatHistory = [];
  smartChatAttachments.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
  smartChatAttachments = [];
  smartChatGeneratedImage = '';
  renderSmartChat();
  renderSmartChatAttachments();
  const imagePreview = byId('smartChatImagePreview'); if (imagePreview) { imagePreview.replaceChildren(); imagePreview.hidden = true; }
  const imageStatus = byId('smartChatImageStatus'); if (imageStatus) imageStatus.textContent = '';
  setSmartChatRequestStatus('idle', 'تم مسح المحادثة. جاهز لاستقبال طلب جديد.');
  showMessage('تم مسح المحادثة.');
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* use the compatible fallback below */ }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('تعذر النسخ من هذا المتصفح.');
}

async function smartCopyResult(): Promise<void> {
  const result = w._smartLastResult || {};
  const text = result.mode === 'outline'
    ? articleOutlineMarkdown(readOutlineDraft() || w._articleOutlineDraft, (byId('aiLanguage') as HTMLSelectElement | null)?.value || 'ar')
    : result.mode === 'edit'
      ? JSON.stringify(result.scope === 'selection' ? { replacementHtml: result.replacementHtml } : { findHtml: result.findHtml, replacementHtml: result.replacementHtml }, null, 2)
      : String(result.html || '');
  if (!text.trim()) { showMessage('لا يوجد محتوى للنسخ'); return; }
  try { await copyText(text); showMessage('تم النسخ'); } catch { showMessage('تعذر النسخ؛ حدّد النص وانسخه يدوياً.'); }
}

function smartInsertResult(): void {
  const result = w._smartLastResult;
  if (!result) { showMessage('لا توجد نتيجة'); return; }
  if (result.mode === 'outline') { applyArticleOutline(); return; }
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (!editor) { showMessage('محرر المقال غير متاح'); return; }
  const current = editor.value;
  if (result.mode === 'edit') {
    if (current !== result.baseHtml) { showMessage('تغير المقال بعد إنشاء الاقتراح؛ أعد توليده قبل التطبيق.'); return; }
    let next = current;
    let cursor = 0;
    if (result.scope === 'selection') {
      if (current.slice(result.start, result.end) !== result.originalHtml) { showMessage('لم يعد التحديد مطابقاً؛ أعد فتح المساعد وحدد النص من جديد.'); return; }
      next = current.slice(0, result.start) + result.replacementHtml + current.slice(result.end);
      cursor = result.start + result.replacementHtml.length;
    } else {
      const index = current.indexOf(result.findHtml);
      if (index < 0 || current.indexOf(result.findHtml, index + 1) >= 0) { showMessage('تعذر تحديد موضع التعديل بأمان؛ لم يتغير المقال.'); return; }
      next = current.slice(0, index) + result.replacementHtml + current.slice(index + result.findHtml.length);
      cursor = index + result.replacementHtml.length;
    }
    showArticleStructureChecklist(next, {
      mode: 'insert', baseHtml: current,
      onContinue: () => {
        if (editor.value !== current) { showMessage('تغيّر المقال أثناء المراجعة؛ لم يُطبق التعديل. أعد إنشاء الاقتراح.'); return; }
        applyEditorHtml(next, cursor);
        showMessage('تم تطبيق التعديل وحفظه في سجل التراجع.');
        w.closeSheet?.('smartAssistantSheet');
      },
    });
    return;
  }

  const raw = String(result.html || '').trim();
  if (!raw) { showMessage('لا يوجد محتوى'); return; }
  const format = w._smartFormat || 'html';
  const html = format === 'plain' ? toParagraphHtml(raw, true) : cleanHtml(raw);
  const mode = (byId('smartInsertMode') as HTMLSelectElement | null)?.value || 'append';
  const selection = (w._smartSelection || captureSelection()) as EditorSelection;
  let next = current;
  let cursor = current.length;
  if (mode === 'replace-selection') {
    if (selection.start === selection.end || current.slice(selection.start, selection.end) !== selection.html) { showMessage('حدد نصاً في المحرر قبل الإدراج أو أعد فتح المساعد.'); return; }
    next = current.slice(0, selection.start) + html + current.slice(selection.end);
    cursor = selection.start + html.length;
  } else if (mode === 'cursor') {
    const position = Math.max(0, Math.min(selection.start, current.length));
    const separator = position > 0 && !current.slice(0, position).endsWith('\n') ? '\n\n' : '';
    next = current.slice(0, position) + separator + html + current.slice(position);
    cursor = position + separator.length + html.length;
  } else {
    const separator = current && !current.endsWith('\n') ? '\n\n' : '';
    next = current + separator + html;
    cursor = next.length;
  }
  showArticleStructureChecklist(next, {
    mode: 'insert', baseHtml: current,
    onContinue: () => {
      if (editor.value !== current) { showMessage('تغيّر المقال أثناء المراجعة؛ لم يُدرج المحتوى. أعد اختيار الموضع وحاول مجدداً.'); return; }
      applyEditorHtml(next, cursor);
      showMessage('تم إدراج المحتوى في المحرر.');
      w.closeSheet?.('smartAssistantSheet');
    },
  });
}

function improveTextToHtml(text: string, originalHtml: string, insertMode: boolean): string {
  const blockContext = insertMode || /^\s*<(p|div|h[1-6]|li|blockquote|ul|ol|section|article)\b/i.test(originalHtml);
  return toParagraphHtml(text, blockContext);
}

function openImproveMode(): void {
  const input = byId('improveTextInput') as HTMLTextAreaElement | null;
  const selection = captureSelection();
  w._smartSelection = selection;
  w._improveTarget = null;
  w._improveLastResult = '';
  w._improveOriginalText = '';
  const diff = byId('improveResultDiff'); if (diff) { diff.replaceChildren(); diff.hidden = true; }
  if (input && !input.value.trim() && selection.html.trim()) input.value = plainText(selection.html);
  const result = byId('improveResultSection');
  if (result) result.style.display = 'none';
  const apply = byId('applyImproveBtn');
  const copy = byId('copyImproveBtn');
  if (apply) apply.style.display = 'none';
  if (copy) copy.style.display = 'none';
}

async function runImproveText(): Promise<void> {
  w._improveLastResult = '';
  w._improveTarget = null;
  const previousResults = byId('improveResultSection');
  const previousCopy = byId('copyImproveBtn');
  const previousApply = byId('applyImproveBtn');
  if (previousResults) previousResults.style.display = 'none';
  if (previousCopy) previousCopy.style.display = 'none';
  if (previousApply) previousApply.style.display = 'none';
  const input = byId('improveTextInput') as HTMLTextAreaElement | null;
  const selection = (w._smartSelection || captureSelection()) as EditorSelection;
  const text = input?.value.trim() || plainText(selection.html);
  if (!text) { showMessage('حدد نصاً من المحرر أو الصق النص الذي تريد تحسينه.'); return; }
  const language = (byId('aiLanguage') as HTMLSelectElement | null)?.value || 'ar';
  const action = w._improveAction || 'rewrite';
  const button = byId('improveRunBtn') as HTMLButtonElement | null;
  const progress = byId('improveProgressBar');
  const results = byId('improveResultSection');
  const resultBox = byId('improveResultBox');
  const copy = byId('copyImproveBtn');
  const apply = byId('applyImproveBtn');
  const labels: Record<string, string> = { rewrite: 'إعادة صياغة', summarize: 'تلخيص', expand: 'توسيع', simplify: 'تبسيط', shorten: 'اختصار', fix: 'تصحيح' };
  w._improveTarget = { ...selection, typedText: !!input?.value.trim() };
  w._improveOriginalText = text;
  if (button) { button.disabled = true; button.textContent = 'جارٍ التحسين…'; }
  if (progress) progress.style.display = 'block';
  if (results) results.style.display = 'none';
  try {
    const request = w.modweebPrompts.improveText({ text, action, language });
    const improved = await callAI(request.systemPrompt, request.userPrompt, { maxTokens: 4000 });
    w._improveLastResult = String(improved || '').trim();
    if (!w._improveLastResult) throw new Error('لم يُرجع النموذج نصاً محسناً.');
    const label = byId('improveResultLabel');
    if (label) label.textContent = `النتيجة — ${labels[action] || ''}`;
    if (resultBox) resultBox.textContent = w._improveLastResult;
    renderDiffPairs(byId('improveResultDiff'), [{ before: text, after: w._improveLastResult }]);
    if (results) results.style.display = 'block';
    if (copy) copy.style.display = 'inline-flex';
    if (apply) apply.style.display = 'inline-flex';
    showMessage('تم تحسين النص. راجعه قبل التطبيق.');
  } catch (error) {
    showMessage(`تعذر تحسين النص: ${error instanceof Error ? error.message : ''}`, 5000);
  } finally {
    if (progress) progress.style.display = 'none';
    if (button) { button.disabled = false; button.textContent = 'تحسين'; }
  }
}

function applyImproveResult(): void {
  const result = String(w._improveLastResult || '').trim();
  const target = w._improveTarget as EditorSelection | null;
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (!result || !editor || !target) { showMessage('لا توجد نتيجة أو هدف صالح للتطبيق.'); return; }
  if (editor.value !== target.baseHtml) { showMessage('تغير المقال بعد التحسين؛ أعد العملية لتفادي استبدال نص غير مقصود.'); return; }
  const replacement = improveTextToHtml(result, target.html, target.start === target.end);
  const next = editor.value.slice(0, target.start) + replacement + editor.value.slice(target.end);
  const baseHtml = editor.value;
  showArticleStructureChecklist(next, {
    mode: 'insert', baseHtml,
    onContinue: () => {
      if (editor.value !== baseHtml) { showMessage('تغيّر المقال أثناء المراجعة؛ لم يُطبق التحسين. أعد إنشاءه على النص الحالي.'); return; }
      applyEditorHtml(next, target.start + replacement.length);
      showMessage('تم تطبيق التحسين وحفظه في سجل التراجع.');
      const apply = byId('applyImproveBtn');
      if (apply) apply.style.display = 'none';
    },
  });
}

function installPublishChecklistGuard(): void {
  const original = w.publishToBlogger;
  if (typeof original !== 'function' || original.__articleChecklistGuarded) return;
  const guarded = function (this: unknown, ...args: any[]) {
    if (args[0] === 1 || args[1]?.internal === true) return original.apply(this, args);
    const html = currentArticleHtml();
    if (!html.trim()) { showMessage('لا يوجد محتوى مقال صالح للفحص أو النشر.'); return; }
    if (activeStructureAction?.mode === 'publish') {
      showMessage('قائمة الفحص مفتوحة بالفعل؛ راجعها قبل متابعة النشر.');
      return;
    }
    showArticleStructureChecklist(html, {
      mode: 'publish',
      baseHtml: html,
      onContinue: () => {
        if (currentArticleHtml() !== html) {
          showMessage('تغيّر المقال بعد الفحص؛ لم يبدأ النشر. أعد فحص النسخة الحالية.');
          showArticleStructureChecklist(currentArticleHtml());
          return;
        }
        return original.apply(this, args);
      },
    });
  } as typeof original & { __articleChecklistGuarded?: boolean };
  guarded.__articleChecklistGuarded = true;
  w.publishToBlogger = guarded;
}

async function copyImproveResult(): Promise<void> {
  const result = String(w._improveLastResult || '').trim();
  if (!result) { showMessage('لا يوجد محتوى للنسخ'); return; }
  try { await copyText(result); showMessage('تم النسخ'); } catch { showMessage('تعذر النسخ؛ حدّد النص وانسخه يدوياً.'); }
}

export function installArticleAssistant(): void {
  const originalOpenSheet = w.openSheet;
  if (typeof originalOpenSheet === 'function' && !originalOpenSheet.__modweebRouted) {
    const routed = function (this: any, id: string, ...args: unknown[]) {
      if (id === 'aiAgentSheet') { w.openAgent?.(); return; }
      if (id === 'bloggerSettingsSheet') { w.openBloggerSettingsFromPublish?.(); return; }
      if (id !== 'articleStructureCheckSheet') activeStructureAction = null;
      return originalOpenSheet.call(this, id, ...args);
    } as typeof originalOpenSheet & { __modweebRouted?: boolean };
    routed.__modweebRouted = true;
    w.openSheet = routed;
  }
  const originalCloseSheet = w.closeSheet;
  if (typeof originalCloseSheet === 'function' && !originalCloseSheet.__articleChecklistRouted) {
    const routedClose = function (this: any, id: string, ...args: unknown[]) {
      if (id === 'articleStructureCheckSheet') activeStructureAction = null;
      return originalCloseSheet.call(this, id, ...args);
    } as typeof originalCloseSheet & { __articleChecklistRouted?: boolean };
    routedClose.__articleChecklistRouted = true;
    w.closeSheet = routedClose;
  }

  const configureReturn = (buttonId: string, action: () => void) => {
    const button = byId(buttonId) as HTMLButtonElement | null;
    if (!button) return;
    button.onclick = (event) => { event.preventDefault(); action(); };
  };
  configureReturn('aiSettingsBackBtn', () => w.setAIPopupTab?.('generate'));
  configureReturn('bloggerSettingsBackBtn', () => w.setBloggerPublishTab?.('compose'));
  configureReturn('smartImproveBackBtn', () => w.setSmartAssistantTab?.('assistant'));

  const outlineSections = byId('articleOutlineSections');
  outlineSections?.addEventListener('input', handleOutlineSectionEvent);
  outlineSections?.addEventListener('click', handleOutlineSectionEvent);
  byId('addArticleOutlineSection')?.addEventListener('click', () => {
    const draft = w._articleOutlineDraft as ArticleOutline | null;
    if (!draft) { showMessage('أنشئ مخططاً أولاً ثم أضف الأقسام.'); return; }
    if (draft.sections.length >= 18) { showMessage('وصل المخطط إلى الحد الأقصى للأقسام.'); return; }
    draft.sections.push({ heading: '', purpose: '', subheadings: [] });
    renderOutlineSections();
    const lastHeading = outlineSections?.querySelector<HTMLInputElement>('.article-outline-card:last-child input');
    lastHeading?.focus();
  });

  const originalOpenSmart = w.openSmartAssistant;
  const originalOpenImprove = w.openImproveTextSheet;
  w.openImproveTextSheet = () => {
    openImproveMode();
    if (typeof originalOpenImprove === 'function') originalOpenImprove.call(w);
    else w.openSheet?.('improveTextSheet');
  };
  w.openSmartAssistant = (mode: SmartMode = 'assistant') => {
    w._smartSelection = captureSelection();
    w._smartLastResult = null;
    w._smartLastHTML = '';
    const preview = byId('smartResultPreview'); if (preview) preview.style.display = 'none';
    const insert = byId('smartInsertBtn'); if (insert) insert.style.display = 'none';
    const copy = byId('smartCopyBtn'); if (copy) copy.style.display = 'none';
    if (mode === 'outline') {
      w._articleOutlineDraft = null;
      const result = byId('articleOutlineResult'); if (result) result.hidden = true;
      const empty = byId('articleOutlineEmpty'); if (empty) empty.hidden = false;
    }
    originalOpenSmart?.(mode);
    if (mode === 'chat') renderSmartChatQuickActions();
    if (mode === 'edit') {
      const prompt = byId('smartEditPrompt') as HTMLTextAreaElement | null;
      if (prompt && !prompt.value && w._smartSelection.html) prompt.value = 'عدّل الجزء المحدد مع الحفاظ على معناه وتنسيقه.';
    }
  };

  /* Shared article bridge: the standalone chat window uses it to read, inspect and patch the editor. */
  w.modweebArticleEditor = {
    read: currentArticleHtml,
    apply: (html: string) => applyEditorHtml(html, html.length),
    inspect: inspectArticleStructure,
    showChecklist: showArticleStructureChecklist,
  };
  w.smartChatSend = smartChatSend;
  w.smartChatApply = smartChatApply;
  w.smartChatClear = smartChatClear;
  w.toggleSmartChatFullscreen = toggleSmartChatFullscreen;
  w.modweebClearSmartChat = smartChatClear;
  w.smartGenerate = smartGenerate;
  w.smartInsertResult = smartInsertResult;
  w.smartCopyResult = smartCopyResult;
  w.applyArticleOutline = applyArticleOutline;
  w.runArticleOutline = runArticleOutline;
  w.runImproveText = runImproveText;
  w.applyImproveResult = applyImproveResult;
  w.copyImproveResult = copyImproveResult;
  w.runArticleStructureChecklist = runArticleStructureChecklist;
  w.closeArticleStructureChecklist = closeArticleStructureChecklist;
  w.continueArticleChecklistAction = continueArticleChecklistAction;
  w.repairArticleStructure = repairArticleStructure;
  w.regenerateSmartRequestOnCurrentArticle = regenerateSmartRequestOnCurrentArticle;
  w.modweebRefreshSmartChatShortcuts = renderSmartChatQuickActions;
  const attachmentInput = byId('smartChatAttachmentInput') as HTMLInputElement | null;
  const attachButton = byId('smartChatAttachBtn');
  if (attachButton && !attachButton.hasAttribute('data-bound')) {
    attachButton.setAttribute('data-bound', 'true');
    attachButton.addEventListener('click', () => attachmentInput?.click());
  }
  attachmentInput?.addEventListener('change', () => {
    if (attachmentInput.files?.length) void addSmartChatAttachments(attachmentInput.files);
    attachmentInput.value = '';
  });
  byId('smartChatManualSearchBtn')?.addEventListener('click', openManualSmartChatSearch);
  byId('smartChatGenerateImageBtn')?.addEventListener('click', () => void generateSmartChatImage());
  ['aiGenerationMode', 'aiagentActiveProviderSelect'].forEach((id) => byId(id)?.addEventListener('change', updateSmartChatCapabilities));
  updateSmartChatCapabilities();
  renderSmartChatAttachments();
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (editor && !editor.dataset.smartChatShortcutsBound) {
    editor.dataset.smartChatShortcutsBound = 'true';
    ['input', 'click', 'keyup', 'select'].forEach((eventName) => editor.addEventListener(eventName, renderSmartChatQuickActions));
  }
  renderSmartChat();
  renderSmartChatQuickActions();
  installPublishChecklistGuard();
}
