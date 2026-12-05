import type { WorkerAIRequest } from '../main';

export interface ManusTaskResult {
  text: string;
  images: Array<{ filename: string; contentType: 'image/png' | 'image/jpeg' | 'image/webp'; url: string }>;
}

export interface WorkerAIClient {
  configured: boolean;
  manusConfigured: boolean | null;
  baseUrl: string | null;
  generate(request: WorkerAIRequest): Promise<string>;
  generateManus(request: WorkerAIRequest): Promise<string>;
  generateManusResult(request: WorkerAIRequest): Promise<ManusTaskResult>;
  adminStatus(): Promise<{
    authenticated: boolean;
    email: string;
    manusConfigured: boolean;
    manusVerification: 'valid' | 'invalid' | 'unavailable' | 'missing';
    providerConfigured: boolean;
    providerVaultConfigured: boolean;
    providerKeys: Record<string, boolean>;
    modelConfigured: boolean;
    settingsReady: boolean;
    allowedModels: string[];
    currentModel: string;
    workersAiConfigured: boolean;
    workersAiSettingsAvailable: boolean;
    workersAiModels: string[];
    workersAiCurrentModel: string;
  }>;
  saveModel(model: string): Promise<void>;
  saveWorkersAIModel(model: string): Promise<void>;
  testWorkersAI(model?: string): Promise<{ ok: boolean; model: string }>;
  generateWorkersAI(input: { systemPrompt: string; userPrompt: string; model?: string; jsonMode?: boolean; maxTokens?: number; temperature?: number }): Promise<{ text: string; model: string }>;
  getManusUsage(): Promise<Record<string, unknown>>;
  getProviderUsage(): Promise<Record<string, unknown>>;
  newsAutomationStatus(): Promise<Record<string, unknown>>;
  saveNewsAutomationSettings(settings: Record<string, unknown>): Promise<Record<string, unknown>>;
  newsAutomationList(resource: 'sources' | 'news' | 'topics' | 'articles' | 'runs' | 'logs', limit?: number): Promise<Record<string, unknown>>;
  addNewsAutomationSource(source: { name: string; url: string; category: string; format?: 'rss' | 'atom' }): Promise<Record<string, unknown>>;
  stopNewsAutomation(): Promise<Record<string, unknown>>;
  runNewsAutomation(): Promise<Record<string, unknown>>;
  getProviderStatus(): Promise<{ vaultConfigured: boolean; providers: Record<string, boolean> }>;
  migrateProviderKeys(keys: Record<string, string>): Promise<{ saved: string[]; count: number }>;
  removeProviderKey(providerId: string): Promise<void>;
  providerModels(providerId: string): Promise<Array<{ id: string; name: string }>>;
  generateProvider(input: {
    providerId: string; requestId?: string; operation?: 'chat' | 'responses'; systemPrompt: string; userPrompt: string; model: string;
    jsonMode?: boolean; maxTokens?: number; temperature?: number; webSearch?: boolean; analysisDepth?: 'balanced' | 'deep';
    images?: Array<{ dataUrl: string; name?: string; mimeType: string }>;
  }): Promise<{ text: string; sources: Array<{ title: string; url: string }>; usage: Record<string, unknown>; usageTracked: boolean }>;
}

interface WorkerClientOptions {
  pollIntervalMs?: number;
  taskTimeoutMs?: number;
}

const MANUS_POLL_INTERVAL_MS = 4_000;
const MANUS_TASK_TIMEOUT_MS = 15 * 60_000;

export function createWorkerAIClient(workerUrl: string, options: WorkerClientOptions = {}): WorkerAIClient {
  const configuredUrl = String(workerUrl || '').trim();
  const baseUrl = configuredUrl ? configuredUrl.replace(/\/+$/, '') : '';
  const configured = /^https:\/\//i.test(baseUrl);
  const pollIntervalMs = Math.max(0, options.pollIntervalMs ?? MANUS_POLL_INTERVAL_MS);
  const taskTimeoutMs = Math.max(0, options.taskTimeoutMs ?? MANUS_TASK_TIMEOUT_MS);
  const manusPendingPrefix = 'modweeb.manus.pending.v1:';
  const manusPendingTtlMs = 24 * 60 * 60_000;
  let manusConfigured: boolean | null = null;

  async function manusFingerprint(input: WorkerAIRequest): Promise<string> {
    const payload = JSON.stringify({
      systemPrompt: input.systemPrompt, userPrompt: input.userPrompt, jsonMode: input.jsonMode === true,
      webSearch: input.webSearch === true, analysisDepth: input.analysisDepth === 'deep' ? 'deep' : 'balanced',
      taskType: input.taskType || 'ai', images: input.images || [],
    });
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function clearManusPending(storageKey: string): void {
    try { sessionStorage.removeItem(storageKey); } catch { /* storage is optional */ }
  }

  async function request(path: string, init: RequestInit): Promise<unknown> {
    if (!configured) throw new Error('الخادم الآمن غير مضبوط في إعدادات البناء بعد.');
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        ...init,
        credentials: 'include',
        headers: { ...(init.body ? { 'Content-Type': 'text/plain;charset=UTF-8' } : {}), ...(init.headers || {}) },
      });
    } catch {
      throw new Error('تعذر الاتصال بالخادم الآمن. تحقق من إعداد Cloudflare Access وCORS والاتصال.');
    }
    let data: Record<string, unknown> = {};
    try { data = await response.json() as Record<string, unknown>; } catch { /* use a generic error below */ }
    if (!response.ok) {
      const errors: Record<string, string> = {
        unauthorized: 'سجّل الدخول بحساب المالك عبر Cloudflare Access ثم أعد المحاولة.',
        origin_not_allowed: 'عنوان هذه الصفحة غير مسموح به في إعداد الخادم.',
        invalid_request: 'رفض الخادم الطلب بسبب صيغة غير صالحة أو طول المحتوى؛ اختصر التعليمات أو المرفقات ثم أعد المحاولة.',
        rate_limited: 'تم تجاوز حد الطلبات المؤقت. انتظر قليلاً ثم حاول مجدداً.',
        provider_not_configured: 'مسار API العام غير مهيأ لغياب مفتاح المزوّد؛ هذا لا يمنع استخدام Manus Lite عند اختياره.',
        automation_database_not_configured: 'قاعدة D1 للأتمتة غير مربوطة على Worker بعد.',
        automation_database_unavailable: 'تعذر الوصول إلى بيانات منظومة الأخبار.',
        automation_not_ready: 'لا يمكن تشغيل الأتمتة قبل اكتمال التحقق من خط المعالجة.',
        automation_disabled: 'منظومة الأخبار متوقفة أو غير جاهزة للتشغيل.',
        automation_workflow_unavailable: 'خدمة Workflow غير مربوطة أو غير متاحة.',
        invalid_news_source: 'المصدر غير صالح أو نطاقه غير موجود في قائمة النطاقات المعتمدة على الخادم.',
        invalid_schedule_time: 'وقت الجدولة غير صالح.',
        invalid_timezone: 'المنطقة الزمنية غير معروفة.',
        invalid_topics: 'حدد مجالات أخبار صالحة.',
        invalid_daily_article_limit: 'عدد المقالات اليومي خارج الحد المسموح.',
        invalid_daily_generation_limit: 'حد التوليد اليومي خارج الحد المسموح.',
        invalid_quality_threshold: 'حد جودة المقال يجب أن يكون بين 60 و100.',
        publishing_not_configured: 'النشر الآلي غير متاح؛ استخدم وضع الموافقة اليدوية.',
        workers_ai_not_configured: 'Workers AI غير مهيأ في Cloudflare Worker؛ تحقق من binding باسم AI ونشر الإعدادات.',
        workers_ai_model_configuration_invalid: 'قائمة نماذج Workers AI غير صالحة على الخادم.',
        workers_ai_model_not_allowed: 'النموذج المحدد غير موجود في قائمة Workers AI المسموح بها على الخادم.',
        workers_ai_empty_response: 'لم يُرجع Workers AI محتوى صالحاً.',
        workers_ai_upstream_error: 'تعذر تنفيذ الطلب عبر Workers AI؛ تحقق من توفر النموذج وإعدادات Cloudflare.',
        service_not_configured: 'لم تكتمل إعدادات خدمة الذكاء الاصطناعي بعد.',
        upstream_error: 'تعذر إكمال الطلب لدى مزود الذكاء الاصطناعي.',
        generation_failed: 'تعذر توليد المحتوى حالياً.',
        model_not_allowed: 'النموذج المطلوب غير مسموح به على الخادم.',
        manus_not_configured: 'خدمة Manus غير مهيأة. تحقق من سر MANUS_API_KEY وربط KV ومحدد المعدل في Cloudflare Worker.',
        manus_auth_failed: 'رفض Manus مفتاح API. تحقق من صلاحية السر المحفوظ في Cloudflare Worker؛ لم يُكشف المفتاح للمتصفح.',
        manus_rate_limited: 'رفض Manus الطلب مؤقتاً بسبب حد الاستخدام أو الطلبات. انتظر ثم تحقق من سجل الاستخدام في حساب Manus.',
        manus_quota_or_billing: 'رفض Manus الطلب بسبب حالة الحصة أو الفوترة. راجع صفحة الاستخدام والفوترة في Manus؛ لا يمكن تأكيد احتساب هذه الطلبات ضمن أي حصة مجانية.',
        manus_prompt_too_long: 'تعليمات الطلب أطول من الحد الآمن لـManus. اختصر التعليمات الإضافية أو أزل السياق الزائد ثم أعد المحاولة؛ لم تُرسل المهمة إلى Manus.',
        manus_request_rejected: 'رفض Manus صيغة الطلب، ولم تُنشأ المهمة. اختصر السياق أو أزل المرفق غير المدعوم ثم أعد المحاولة.',
        manus_payload_too_large: 'حجم المرفقات أكبر من الحد الآمن لهذا الطلب. قلّل عدد الصور أو حجمها ثم أعد المحاولة.',
        manus_upstream_error: 'تعذر إنشاء مهمة Manus حالياً؛ تحقق من حالة الخدمة ثم أعد المحاولة.',
        manus_service_unavailable: 'تعذر الاتصال بخدمة Manus حالياً.',
        manus_invalid_response: 'أعاد Manus استجابة غير متوقعة.',
        manus_task_registry_failed: 'تعذر حفظ حالة مهمة Manus بأمان؛ تحقق من Cloudflare KV قبل إعادة المحاولة.',
        manus_idempotency_unavailable: 'تعذر تسجيل معرّف الطلب بأمان؛ لم يُرسل الطلب إلى Manus.',
        manus_request_conflict: 'استُخدم معرّف الطلب نفسه لمحتوى مختلف؛ لم يُرسل طلب جديد.',
        manus_request_in_progress: 'الطلب نفسه قيد المعالجة أو لم تُحسم حالته بعد؛ لا تعِد الإرسال الآن.',
        manus_result_unknown: 'تعذر تأكيد نتيجة طلب Manus؛ ربما بدأ التنفيذ. تحقق من سجل Manus قبل إنشاء محاولة جديدة.',
        manus_request_failed: 'لم يُنشأ الطلب بسبب فشل معروف؛ ابدأ محاولة جديدة بعد معالجة السبب.',
        manus_task_not_found: 'انتهت صلاحية مهمة Manus أو لم تعد متاحة لهذا الحساب.',
        manus_status_unavailable: 'تعذر جلب حالة مهمة Manus حالياً.',
        manus_balance_unverified: 'تعذر التحقق من الرصيد الرسمي في Manus؛ لم يُنشأ الطلب لتجنب بدء مهمة دون معرفة الرصيد المتاح.',
        manus_no_available_credits: 'الرصيد القابل للصرف في Manus يساوي صفراً؛ لم يُنشأ الطلب.',
        manus_usage_unavailable: 'تعذر جلب الرصيد أو سجل الاستخدام الرسمي من Manus.',
        provider_vault_not_configured: 'خزنة مزودي API في Cloudflare غير مهيأة بعد؛ لن تُرسل المفاتيح حتى يُضبط سر التشفير في Worker.',
        provider_vault_unavailable: 'تعذر الوصول إلى خزنة مفاتيح المزودين في Cloudflare.',
        provider_key_not_configured: 'لا يوجد مفتاح محفوظ لهذا المزود في Cloudflare. افتح الخزنة المحلية وانقل المفتاح أولاً.',
        provider_auth_failed: 'رفض المزود المفتاح المحفوظ؛ راجع صلاحية المفتاح والاشتراك في لوحة المزود.',
        provider_model_not_found: 'النموذج المحدد غير موجود لدى المزود؛ يمكن اكتشاف نموذج آخر متاح بأمان.',
        provider_rate_limited: 'فرض مزود API حدّاً مؤقتاً؛ انتظر قبل إرسال طلب جديد.',
        provider_upstream_error: 'رفض مزود API الطلب؛ لم يُعد التطبيق إرساله تلقائياً.',
        provider_service_unavailable: 'تعذر الاتصال بمزود API.',
        provider_usage_unavailable: 'تعذر قراءة عدادات استهلاك مزودي API من Cloudflare.',
        provider_result_unknown: 'انتهى الطلب دون نتيجة مؤكدة؛ قد يكون المزود نفّذه أو احتسبه. تحقق من سجل المزود قبل إعادة الإرسال؛ لا توجد إعادة تلقائية.',
        provider_request_in_progress: 'الطلب نفسه قيد المعالجة على الخادم؛ انتظر قليلاً ولا تنشئ طلباً مكرراً.',
        provider_request_conflict: 'معرّف الطلب استُخدم لمحتوى مختلف؛ أنشئ محاولة جديدة من واجهة الأداة.',
        provider_result_unavailable: 'حُفظ الطلب كمكتمل لكن تعذر استرجاع نتيجته بأمان؛ تحقق من سجل المزود قبل محاولة جديدة.',
        provider_idempotency_unavailable: 'تعذر إنشاء قفل منع التكرار؛ لم يُرسل الطلب إلى المزود.',
      };
      const code = typeof data.error === 'string' ? data.error : '';
      const error = new Error(errors[code] || 'تعذر تنفيذ الطلب الآمن.');
      Object.assign(error, { code, httpStatus: response.status });
      throw error;
    }
    return data;
  }

  async function generateManusResult(input: WorkerAIRequest): Promise<ManusTaskResult> {
    const fingerprint = await manusFingerprint(input);
    const storageKey = `${manusPendingPrefix}${fingerprint}`;
    let requestId = input.requestId || crypto.randomUUID();
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as { requestId?: unknown; createdAt?: unknown } | null;
      if (saved && typeof saved.requestId === 'string' && typeof saved.createdAt === 'number' && Date.now() - saved.createdAt < manusPendingTtlMs) {
        requestId = saved.requestId;
      } else {
        sessionStorage.removeItem(storageKey);
        sessionStorage.setItem(storageKey, JSON.stringify({ requestId, createdAt: Date.now() }));
      }
    } catch { /* the server requestId still protects retries within one call */ }
    let created: { jobId?: unknown };
    try {
      created = await request('/api/manus/create', {
        method: 'POST',
        body: JSON.stringify({
          systemPrompt: input.systemPrompt,
          userPrompt: input.userPrompt,
          requestId,
          jsonMode: input.jsonMode === true,
          webSearch: input.webSearch === true,
          analysisDepth: input.analysisDepth === 'deep' ? 'deep' : 'balanced',
          taskType: input.taskType || 'ai',
          ...(Array.isArray(input.images) && input.images.length ? { images: input.images } : {}),
        }),
      }) as { jobId?: unknown };
    } catch (error) {
      const code = (error as Error & { code?: string })?.code;
      if (['manus_no_available_credits', 'manus_balance_unverified', 'manus_prompt_too_long', 'manus_request_rejected', 'manus_quota_or_billing', 'manus_rate_limited', 'manus_auth_failed', 'manus_idempotency_unavailable', 'manus_not_configured', 'service_not_configured', 'invalid_request'].includes(String(code))) {
        clearManusPending(storageKey);
      }
      throw error;
    }
    if (typeof created.jobId !== 'string' || !created.jobId) throw new Error('لم يُرجع الخادم معرّف مهمة Manus صالحاً.');
    const onProgress = input.onProgress;
    onProgress?.('أُنشئت مهمة Manus Lite؛ يجري تنفيذ طلب الذكاء الاصطناعي في الخلفية…');
    const startedAt = Date.now();
    const deadline = startedAt + taskTimeoutMs;
    while (Date.now() < deadline) {
      if (pollIntervalMs) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      const status = await request(`/api/manus/status?job_id=${encodeURIComponent(created.jobId)}`, { method: 'GET' }) as {
        status?: unknown;
        text?: unknown;
        images?: unknown;
      };
      if (status.status === 'completed') {
        const text = typeof status.text === 'string' ? status.text : '';
        const images = Array.isArray(status.images) ? status.images.flatMap((image): ManusTaskResult['images'] => {
          if (!image || typeof image !== 'object') return [];
          const item = image as Record<string, unknown>;
          const contentType = item.contentType;
          if (!['image/png', 'image/jpeg', 'image/webp'].includes(String(contentType)) || typeof item.url !== 'string') return [];
          try {
            const url = new URL(item.url);
            if (url.protocol !== 'https:') return [];
            return [{
              filename: typeof item.filename === 'string' ? item.filename : 'manus-image',
              contentType: contentType as ManusTaskResult['images'][number]['contentType'],
              url: url.href,
            }];
          } catch { return []; }
        }).slice(0, 4) : [];
        if (text.trim() || images.length) {
          clearManusPending(storageKey);
          return { text, images };
        }
        throw new Error('اكتملت مهمة Manus دون نص أو صورة قابلة للاستخدام.');
      }
      if (status.status === 'failed') throw new Error('انتهت مهمة Manus دون نتيجة صالحة؛ راجع سجل المهام والاستخدام في حساب Manus.');
      if (status.status === 'waiting') throw new Error('توقفت مهمة Manus بانتظار تفاعل غير متاح داخل هذه الواجهة؛ افتح المهمة في Manus ثم أعد المحاولة.');
      if (status.status !== 'running') throw new Error('أعاد الخادم حالة غير معروفة لمهمة Manus.');
      const minutes = Math.floor((Date.now() - startedAt) / 60_000);
      onProgress?.(`Manus Lite يعمل على الطلب… مضت ${minutes} دقيقة.`);
    }
    throw new Error('استغرقت مهمة Manus أكثر من 15 دقيقة؛ قد يستمر تنفيذها في حساب Manus، فتحقق من سجل المهام قبل إعادة المحاولة.');
  }

  return {
    configured,
    get manusConfigured() { return manusConfigured; },
    baseUrl: configured ? baseUrl : null,
    async generate(input) {
      const data = await request('/api/generate', {
        method: 'POST',
        body: JSON.stringify({
          systemPrompt: input.systemPrompt,
          userPrompt: input.userPrompt,
          jsonMode: input.jsonMode === true,
          ...(input.model ? { model: input.model } : {}),
        }),
      }) as { text?: unknown };
      if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('لم يُرجع الخادم الآمن محتوى صالحاً.');
      return data.text;
    },
    async generateManus(input) {
      const result = await generateManusResult(input);
      if (!result.text.trim()) throw new Error('اكتملت مهمة Manus دون نص صالح للاستخدام.');
      return result.text;
    },
    generateManusResult,
    async adminStatus() {
      const result = await request('/api/admin/status', { method: 'GET' }) as {
        authenticated: boolean; email: string; manusConfigured: boolean; manusVerification?: string;
        providerConfigured: boolean; providerVaultConfigured?: boolean; providerKeys?: Record<string, boolean>;
        modelConfigured: boolean; settingsReady: boolean;
        allowedModels: string[]; currentModel: string;
        workersAiConfigured?: boolean; workersAiSettingsAvailable?: boolean; workersAiModels?: string[]; workersAiCurrentModel?: string;
      };
      manusConfigured = result.manusConfigured === true;
      const manusVerification = ['valid', 'invalid', 'unavailable', 'missing'].includes(String(result.manusVerification))
        ? result.manusVerification as 'valid' | 'invalid' | 'unavailable' | 'missing'
        : result.manusConfigured ? 'valid' : 'missing';
      return {
        ...result,
        providerVaultConfigured: result.providerVaultConfigured === true,
        providerKeys: result.providerKeys || {},
        manusVerification,
        workersAiConfigured: result.workersAiConfigured === true,
        workersAiSettingsAvailable: result.workersAiSettingsAvailable === true,
        workersAiModels: Array.isArray(result.workersAiModels) ? result.workersAiModels : [],
        workersAiCurrentModel: typeof result.workersAiCurrentModel === 'string' ? result.workersAiCurrentModel : '',
      };
    },
    async saveModel(model) {
      await request('/api/admin/settings', { method: 'POST', body: JSON.stringify({ model }) });
    },
    async saveWorkersAIModel(model) {
      await request('/api/admin/workers-ai/settings', { method: 'POST', body: JSON.stringify({ model }) });
    },
    async testWorkersAI(model) {
      const result = await request('/api/workers-ai/test', { method: 'POST', body: JSON.stringify(model ? { model } : {}) }) as { ok?: unknown; model?: unknown };
      if (result.ok !== true || typeof result.model !== 'string') throw new Error('أعاد الخادم نتيجة اختبار غير صالحة.');
      return { ok: true, model: result.model };
    },
    async generateWorkersAI(input) {
      const result = await request('/api/workers-ai/generate', {
        method: 'POST',
        body: JSON.stringify({
          systemPrompt: input.systemPrompt,
          userPrompt: input.userPrompt,
          ...(input.model ? { model: input.model } : {}),
          jsonMode: input.jsonMode === true,
          maxTokens: input.maxTokens || 4_000,
          temperature: typeof input.temperature === 'number' ? input.temperature : 0.5,
        }),
      }) as { text?: unknown; model?: unknown };
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('لم يُرجع Workers AI محتوى صالحاً.');
      return { text: result.text, model: typeof result.model === 'string' ? result.model : '' };
    },
    async getManusUsage() {
      return await request('/api/manus/usage', { method: 'GET' }) as Record<string, unknown>;
    },
    async getProviderUsage() {
      return await request('/api/provider/usage', { method: 'GET' }) as Record<string, unknown>;
    },
    async newsAutomationStatus() {
      return await request('/api/admin/news-automation/status', { method: 'GET' }) as Record<string, unknown>;
    },
    async saveNewsAutomationSettings(settings) {
      return await request('/api/admin/news-automation/settings', { method: 'POST', body: JSON.stringify(settings) }) as Record<string, unknown>;
    },
    async newsAutomationList(resource, limit = 50) {
      const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), 100)) : 50;
      return await request(`/api/admin/news-automation/${resource}?limit=${safeLimit}`, { method: 'GET' }) as Record<string, unknown>;
    },
    async addNewsAutomationSource(source) {
      return await request('/api/admin/news-automation/sources', { method: 'POST', body: JSON.stringify(source) }) as Record<string, unknown>;
    },
    async stopNewsAutomation() {
      return await request('/api/admin/news-automation/stop', { method: 'POST', body: JSON.stringify({}) }) as Record<string, unknown>;
    },
    async runNewsAutomation() {
      return await request('/api/admin/news-automation/run', { method: 'POST', body: JSON.stringify({}) }) as Record<string, unknown>;
    },
    async getProviderStatus() {
      return await request('/api/admin/provider-keys', { method: 'GET' }) as { vaultConfigured: boolean; providers: Record<string, boolean> };
    },
    async migrateProviderKeys(keys) {
      return await request('/api/admin/provider-keys/migrate', { method: 'POST', body: JSON.stringify({ keys }) }) as { saved: string[]; count: number };
    },
    async removeProviderKey(providerId) {
      await request('/api/admin/provider-keys/remove', { method: 'POST', body: JSON.stringify({ providerId }) });
    },
    async providerModels(providerId) {
      const result = await request('/api/provider/models', { method: 'POST', body: JSON.stringify({ providerId }) }) as { models?: unknown };
      if (!Array.isArray(result.models)) return [];
      return result.models.flatMap((model): Array<{ id: string; name: string }> => {
        if (!model || typeof model !== 'object') return [];
        const row = model as Record<string, unknown>;
        if (typeof row.id !== 'string') return [];
        return [{ id: row.id, name: typeof row.name === 'string' ? row.name : row.id }];
      });
    },
    async generateProvider(input) {
      const result = await request('/api/provider/generate', {
        method: 'POST',
        body: JSON.stringify({
          ...input,
          requestId: input.requestId || crypto.randomUUID(),
          operation: input.operation || 'chat',
          jsonMode: input.jsonMode === true,
          maxTokens: input.maxTokens || 4_000,
          temperature: typeof input.temperature === 'number' ? input.temperature : 0.7,
          webSearch: input.webSearch === true,
          analysisDepth: input.analysisDepth === 'deep' ? 'deep' : 'balanced',
          images: input.images || [],
        }),
      }) as Record<string, unknown>;
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('لم يُرجع المزود محتوى صالحاً.');
      return {
        text: result.text,
        sources: Array.isArray(result.sources) ? result.sources.filter((source): source is { title: string; url: string } => !!source && typeof source === 'object' && typeof (source as Record<string, unknown>).url === 'string') : [],
        usage: result.usage && typeof result.usage === 'object' ? result.usage as Record<string, unknown> : {},
        usageTracked: result.usageTracked === true,
      };
    },
  };
}

const configuredUrl = String(import.meta.env.VITE_WORKER_URL || '').trim();
export const workerAI = createWorkerAIClient(configuredUrl);
