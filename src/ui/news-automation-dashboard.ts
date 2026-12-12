import type { WorkerAIClient } from '../ai/worker-client';

type Resource = 'sources' | 'news' | 'topics' | 'articles' | 'runs' | 'logs';
type NewsSettings = {
  enabled: boolean;
  dailyTime: string;
  timezone: string;
  topics: string[];
  dailyArticleLimit: number;
  model: string;
  publishMode: 'manual';
  minimumQuality: number;
  dailyGenerationLimit: number;
};

const CATEGORIES = [
  ['ai', 'الذكاء الاصطناعي'], ['technology', 'التقنية'], ['mobile', 'الهواتف'],
  ['software', 'البرمجيات'], ['security', 'الأمن السيبراني'], ['cloud', 'الحوسبة السحابية'], ['web', 'الويب'],
] as const;
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const RESOURCE_INFO: Record<Resource, { title: string; fields: Array<[string, string]> }> = {
  sources: { title: 'المصادر المسجلة', fields: [['name', 'المصدر'], ['url', 'الرابط'], ['category', 'المجال'], ['enabled', 'مفعّل'], ['last_checked_at', 'آخر فحص'], ['last_error_code', 'آخر خطأ']] },
  news: { title: 'الأخبار المجموعة', fields: [['title', 'العنوان'], ['source_name', 'المصدر'], ['published_at', 'تاريخ النشر'], ['status', 'الحالة'], ['relevance_score', 'الصلة'], ['trust_score', 'الثقة']] },
  topics: { title: 'الموضوعات', fields: [['title', 'الموضوع'], ['category', 'المجال'], ['status', 'الحالة'], ['score', 'التقييم'], ['created_at', 'تاريخ الإنشاء']] },
  articles: { title: 'المقالات', fields: [['title', 'العنوان'], ['status', 'الحالة'], ['quality_score', 'الجودة'], ['publish_state', 'النشر'], ['created_at', 'تاريخ الإنشاء']] },
  runs: { title: 'عمليات التشغيل', fields: [['trigger_type', 'المشغّل'], ['status', 'الحالة'], ['current_stage', 'المرحلة'], ['started_at', 'البداية'], ['completed_at', 'الانتهاء'], ['error_code', 'رمز الخطأ']] },
  logs: { title: 'سجل النظام', fields: [['level', 'المستوى'], ['stage', 'المرحلة'], ['code', 'الرمز'], ['message', 'التفاصيل'], ['created_at', 'الوقت']] },
};

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const asRecord = (value: unknown): Record<string, any> => value && typeof value === 'object' ? value as Record<string, any> : {};
const arNum = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat('ar').format(value) : '—';
const display = (value: unknown) => value === null || value === undefined || value === '' ? '—' : typeof value === 'boolean' ? value ? 'نعم' : 'لا' : String(value);

export function installNewsAutomationDashboard(client: WorkerAIClient): void {
  const sheet = byId('newsAutomationSheet');
  if (!sheet) return;
  const root = sheet as HTMLElement;
  const login = byId<HTMLAnchorElement>('newsDashboardAccessLink');
  /* The worker root only answers API requests; browser login and Access setup happen in Zero Trust. */
  if (login) login.href = 'https://one.dash.cloudflare.com/';

  let currentStatus: Record<string, any> | null = null;
  let sourceHostsConfigured = false;
  let busy = false;

  const setMessage = (message: string, kind: 'info' | 'error' | 'success' = 'info') => {
    const el = byId('newsDashboardMessage');
    if (!el) return;
    el.textContent = message;
    el.dataset.kind = kind;
    el.hidden = !message;
  };
  const setBusy = (value: boolean) => {
    busy = value;
    root.querySelectorAll<HTMLButtonElement>('[data-news-action]').forEach((button) => {
      if (button.dataset.newsAction !== 'stop') button.disabled = value;
    });
    const refresh = byId<HTMLButtonElement>('newsDashboardRefresh');
    if (refresh) {
      refresh.disabled = value;
      refresh.classList.toggle('loading', value);
    }
  };
  const rows = (value: unknown) => Array.isArray(value) ? value.map(asRecord) : [];

  function renderStatus(status: Record<string, any>): void {
    currentStatus = status;
    const settings = asRecord(status.settings) as Partial<NewsSettings>;
    const readiness = asRecord(status.readiness);
    byId('newsDbValue')!.textContent = readiness.database === true ? 'متصلة' : 'غير متاحة';
    byId('newsPipelineValue')!.textContent = readiness.pipelineReady === true ? 'جاهز' : 'مقفول';
    byId('newsBloggerValue')!.textContent = readiness.bloggerPublishingEnabled === true ? 'مفعّل' : 'متوقف';
    byId('newsSourceCount')!.textContent = arNum(status.sourceCount);
    byId('newsArticleCount')!.textContent = arNum(status.articleCount);
    byId('newsPipelineBadge')!.textContent = readiness.pipelineReady === true ? 'جاهز' : 'غير مكتمل — لا تشغيل';
    byId('newsPipelineBadge')!.classList.toggle('is-ready', readiness.pipelineReady === true);
    byId('newsRunButton')!.setAttribute('disabled', '');
    byId('newsRunButton')!.title = 'التشغيل غير متاح حتى اكتمال خط المعالجة واختباره ونشره.';
    byId('newsDashboardNotice')!.textContent = typeof status.notice === 'string'
      ? status.notice
      : 'الأتمتة متوقفة، والنشر يدوي فقط.';

    const time = byId<HTMLInputElement>('newsDailyTime');
    const timezone = byId<HTMLSelectElement>('newsTimezone');
    const articleLimit = byId<HTMLSelectElement>('newsArticleLimit');
    const generationLimit = byId<HTMLSelectElement>('newsGenerationLimit');
    const quality = byId<HTMLInputElement>('newsQualityThreshold');
    const model = byId<HTMLSelectElement>('newsModel');
    if (time) time.value = settings.dailyTime || '06:00';
    if (timezone) timezone.value = settings.timezone || 'UTC';
    if (articleLimit) articleLimit.value = String(settings.dailyArticleLimit || 1);
    if (generationLimit) generationLimit.value = String(settings.dailyGenerationLimit ?? 1);
    if (quality) quality.value = String(settings.minimumQuality || 85);
    if (model) {
      model.replaceChildren();
      const option = document.createElement('option');
      option.value = MODEL;
      option.textContent = MODEL;
      model.appendChild(option);
      model.value = settings.model || MODEL;
    }
    root.querySelectorAll<HTMLInputElement>('[data-news-topic]').forEach((input) => {
      input.checked = Array.isArray(settings.topics) ? settings.topics.includes(input.value) : ['ai', 'technology'].includes(input.value);
    });

    const recentRuns = rows(status.recentRuns);
    renderCollection('newsRecentRuns', recentRuns, RESOURCE_INFO.runs.fields.slice(0, 5));
    const recentLogs = rows(status.recentLogs);
    renderCollection('newsRecentLogs', recentLogs, RESOURCE_INFO.logs.fields);
  }

  function renderCollection(containerId: string, items: Record<string, any>[], fields: Array<[string, string]>): void {
    const container = byId(containerId);
    if (!container) return;
    container.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'news-empty';
      empty.textContent = 'لا توجد سجلات محفوظة حتى الآن.';
      container.appendChild(empty);
      return;
    }
    for (const item of items.slice(0, 100)) {
      const card = document.createElement('article');
      card.className = 'news-record-card';
      const headingKey = ['title', 'name', 'source_name', 'code'].find((key) => typeof item[key] === 'string' && item[key]);
      const heading = document.createElement('strong');
      heading.textContent = headingKey ? String(item[headingKey]) : 'سجل';
      card.appendChild(heading);
      const details = document.createElement('dl');
      for (const [key, label] of fields) {
        if (key === headingKey || item[key] === undefined || item[key] === null || item[key] === '') continue;
        const dt = document.createElement('dt'); dt.textContent = label;
        const dd = document.createElement('dd');
        if (key === 'url' && typeof item[key] === 'string') {
          try {
            const url = new URL(item[key]);
            if (url.protocol === 'https:') {
              const anchor = document.createElement('a');
              anchor.href = url.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
              anchor.textContent = url.hostname + url.pathname; dd.appendChild(anchor);
            } else dd.textContent = 'رابط غير آمن مخفي';
          } catch { dd.textContent = 'رابط غير صالح'; }
        } else if (key === 'category') dd.textContent = CATEGORIES.find(([id]) => id === item[key])?.[1] || display(item[key]);
        else dd.textContent = display(item[key]);
        details.append(dt, dd);
      }
      card.appendChild(details);
      container.appendChild(card);
    }
  }

  async function loadStatus(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMessage('جارٍ الاتصال بحالة الخادم وقاعدة الأخبار…');
    try {
      const status = asRecord(await client.newsAutomationStatus());
      renderStatus(status);
      setMessage('تم تحديث الحالة من Worker وD1. لم يبدأ أي تشغيل.', 'success');
      await loadResource('sources', false);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'تعذر الاتصال بلوحة الأخبار.';
      setMessage(`${message} إن لم تكن مسجلاً في Cloudflare Access لهذا الخادم فافتح «تسجيل الدخول إلى Access» مرة واحدة في هذا المتصفح، أكمل الدخول، ثم عد واضغط «تحديث الحالة».`, 'error');
      const box = byId('newsDashboardMessage');
      if (box && !box.querySelector('a.news-login-inline')) {
        const link = document.createElement('a');
        link.className = 'news-login-inline';
        link.href = 'https://article-generator-api.modweeb3.workers.dev/api/admin/news-automation/status';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = ' فتح تسجيل الدخول الآن';
        box.appendChild(link);
      }
    } finally { setBusy(false); }
  }

  async function loadResource(resource: Resource, showStatus = true): Promise<void> {
    const target = byId(`newsList-${resource}`);
    if (showStatus && busy) return;
    if (showStatus) setBusy(true);
    if (target) { target.replaceChildren(); const loading = document.createElement('p'); loading.className = 'news-empty'; loading.textContent = 'جارٍ التحميل…'; target.appendChild(loading); }
    try {
      const result = asRecord(await client.newsAutomationList(resource, 100));
      if (resource === 'sources') {
        sourceHostsConfigured = result.allowedHostsConfigured === true;
        const hint = byId('newsSourcesHint');
        if (hint) hint.textContent = sourceHostsConfigured
          ? 'تُحفظ المصادر الجديدة غير مفعّلة افتراضيًا؛ لن تُجلب أخبار حتى اكتمال خط المعالجة.'
          : 'إضافة المصادر معطلة لأن قائمة نطاقات المصادر المعتمدة لم تُضبط بعد على Worker.';
        const add = byId<HTMLButtonElement>('newsAddSourceButton');
        if (add) add.disabled = !sourceHostsConfigured;
        renderCollection('newsList-sources', rows(result.sources), RESOURCE_INFO.sources.fields);
      } else {
        renderCollection(`newsList-${resource}`, rows(result[resource]), RESOURCE_INFO[resource].fields);
      }
    } catch (error) {
      if (target) { target.replaceChildren(); const p = document.createElement('p'); p.className = 'news-empty is-error'; p.textContent = error instanceof Error ? error.message : 'تعذر تحميل السجلات.'; target.appendChild(p); }
    } finally { if (showStatus) setBusy(false); }
  }

  async function saveSettings(): Promise<void> {
    if (busy) return;
    const topics = [...root.querySelectorAll<HTMLInputElement>('[data-news-topic]:checked')].map((item) => item.value);
    const payload: NewsSettings = {
      enabled: false,
      dailyTime: byId<HTMLInputElement>('newsDailyTime')?.value || '06:00',
      timezone: byId<HTMLSelectElement>('newsTimezone')?.value || 'UTC',
      topics,
      dailyArticleLimit: Number(byId<HTMLSelectElement>('newsArticleLimit')?.value || 1),
      model: byId<HTMLSelectElement>('newsModel')?.value || MODEL,
      publishMode: 'manual',
      minimumQuality: Number(byId<HTMLInputElement>('newsQualityThreshold')?.value || 85),
      dailyGenerationLimit: Number(byId<HTMLSelectElement>('newsGenerationLimit')?.value || 1),
    };
    setBusy(true);
    setMessage('جارٍ حفظ الإعدادات الآمنة…');
    try {
      const result = asRecord(await client.saveNewsAutomationSettings(payload));
      if (result.saved !== true) throw new Error('لم يؤكد الخادم حفظ الإعدادات.');
      if (result.settings) renderStatus({ ...(currentStatus || {}), settings: result.settings });
      setMessage('حُفظت الإعدادات. الحالة ما زالت متوقفة، ولا تُطبّق حدود التشغيل فعليًا قبل اكتمال المعالجة.', 'success');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تعذر حفظ الإعدادات.', 'error');
    } finally { setBusy(false); }
  }

  async function addSource(): Promise<void> {
    if (busy || !sourceHostsConfigured) return;
    const name = byId<HTMLInputElement>('newsSourceName')?.value.trim() || '';
    const url = byId<HTMLInputElement>('newsSourceUrl')?.value.trim() || '';
    const category = byId<HTMLSelectElement>('newsSourceCategory')?.value || 'technology';
    setBusy(true);
    setMessage('جارٍ التحقق من المصدر وحفظه غير مفعّل…');
    try {
      await client.addNewsAutomationSource({ name, url, category, format: 'rss' });
      const nameInput = byId<HTMLInputElement>('newsSourceName'); if (nameInput) nameInput.value = '';
      const urlInput = byId<HTMLInputElement>('newsSourceUrl'); if (urlInput) urlInput.value = '';
      setMessage('تم تسجيل المصدر بوضع غير مفعّل. لن يبدأ جمع الأخبار.', 'success');
      await loadResource('sources', false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تعذر إضافة المصدر.', 'error');
    } finally { setBusy(false); }
  }

  async function stopAutomation(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setMessage('جارٍ تثبيت حالة الإيقاف…');
    try {
      await client.stopNewsAutomation();
      setMessage('تم تثبيت الإيقاف في D1. التشغيل التلقائي والنشر إلى Blogger ما زالا مغلقين.', 'success');
      const status = asRecord(await client.newsAutomationStatus());
      renderStatus(status);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تعذر تنفيذ الإيقاف.', 'error');
    } finally { setBusy(false); }
  }

  byId('newsDashboardRefresh')?.addEventListener('click', () => { void loadStatus(); });
  byId('newsSettingsSaveButton')?.addEventListener('click', () => { void saveSettings(); });
  byId('newsAddSourceButton')?.addEventListener('click', () => { void addSource(); });
  byId('newsStopButton')?.addEventListener('click', () => { void stopAutomation(); });
  /* News → article generation: hand the selected topics to the AI window and start generation there.
     Automatic publishing stays disabled; the user reviews the article before publishing. */
  byId('newsGenerateArticleBtn')?.addEventListener('click', () => {
    const selected = [...root.querySelectorAll<HTMLInputElement>('[data-news-topic]:checked')].map((input) => input.value);
    if (!selected.length) { setMessage('اختر موضوعاً واحداً على الأقل أولاً.', 'info'); return; }
    const topicField = byId<HTMLInputElement>('aiTopic');
    if (!topicField) { setMessage('نافذة توليد المقال غير متاحة.', 'error'); return; }
    const labels = selected.map((id) => CATEGORIES.find(([value]) => value === id)?.[1] || id);
    topicField.value = `آخر أخبار ${labels.join(' و ')}: تحليل موجز لأبرز التطورات وتأثيرها على المستخدمين`;
    if (typeof (window as any).openSheet === 'function') (window as any).openSheet('aiPopup');
    byId('newsDashboardSheet')?.classList.remove('show');
    setMessage('فُتحت نافذة الذكاء الاصطناعي بالعنوان المقترح؛ اضغط «توليد المقال» فيها. لن يُنشر شيء تلقائياً.', 'success');
    if (typeof (window as any).aiGenerateArticle === 'function') (window as any).aiGenerateArticle();
  });
  byId('newsRunButton')?.addEventListener('click', () => {
    setMessage('التشغيل مقفول لأن خط المعالجة غير مكتمل. لم يُرسل أي طلب تشغيل.', 'error');
  });
  root.querySelectorAll<HTMLButtonElement>('[data-news-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        const resource = button.dataset.newsTab as Resource | 'overview' | 'settings';
        root.querySelectorAll<HTMLButtonElement>('[data-news-tab]').forEach((item) => {
          const active = item === button;
          item.classList.toggle('active', active);
          item.setAttribute('aria-selected', String(active));
        });
        root.querySelectorAll<HTMLElement>('[data-news-panel]').forEach((panel) => {
        const selected = panel.dataset.newsPanel === resource;
        panel.hidden = !selected;
        panel.classList.toggle('active', selected);
      });
      if (['sources', 'news', 'topics', 'articles', 'runs', 'logs'].includes(resource)) void loadResource(resource as Resource);
      });
    });
  byId('newsAutomationToolbarBtn')?.addEventListener('click', () => { void loadStatus(); });
}
