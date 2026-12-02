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
    modelConfigured: boolean;
    settingsReady: boolean;
    allowedModels: string[];
    currentModel: string;
  }>;
  saveModel(model: string): Promise<void>;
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
  let manusConfigured: boolean | null = null;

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
        service_not_configured: 'لم تكتمل إعدادات خدمة الذكاء الاصطناعي بعد.',
        upstream_error: 'تعذر إكمال الطلب لدى مزود الذكاء الاصطناعي.',
        generation_failed: 'تعذر توليد المحتوى حالياً.',
        model_not_allowed: 'النموذج المطلوب غير مسموح به على الخادم.',
        manus_not_configured: 'خدمة Manus غير مهيأة. تحقق من سر MANUS_API_KEY وربط KV ومحدد المعدل في Cloudflare Worker.',
        manus_auth_failed: 'رفض Manus مفتاح API. تحقق من صلاحية السر المحفوظ في Cloudflare Worker؛ لم يُكشف المفتاح للمتصفح.',
        manus_rate_limited: 'رفض Manus الطلب مؤقتاً بسبب حد الاستخدام أو الطلبات. انتظر ثم تحقق من سجل الاستخدام في حساب Manus.',
        manus_quota_or_billing: 'رفض Manus الطلب بسبب حالة الحصة أو الفوترة. راجع صفحة الاستخدام والفوترة في Manus؛ لا يمكن تأكيد احتساب هذه الطلبات ضمن أي حصة مجانية.',
        manus_request_rejected: 'رفض Manus الطلب. قد يتجاوز حدّ النص التقريبي البالغ 5,000 رمز أو يحتوي مرفقاً/صيغة غير مدعومة؛ قلّل السياق وأعد المحاولة.',
        manus_payload_too_large: 'حجم المرفقات أكبر من الحد الآمن لهذا الطلب. قلّل عدد الصور أو حجمها ثم أعد المحاولة.',
        manus_upstream_error: 'تعذر إنشاء مهمة Manus حالياً؛ تحقق من حالة الخدمة ثم أعد المحاولة.',
        manus_service_unavailable: 'تعذر الاتصال بخدمة Manus حالياً.',
        manus_invalid_response: 'أعاد Manus استجابة غير متوقعة.',
        manus_task_registry_failed: 'تعذر حفظ حالة مهمة Manus بأمان؛ تحقق من Cloudflare KV قبل إعادة المحاولة.',
        manus_task_not_found: 'انتهت صلاحية مهمة Manus أو لم تعد متاحة لهذا الحساب.',
        manus_status_unavailable: 'تعذر جلب حالة مهمة Manus حالياً.',
      };
      const code = typeof data.error === 'string' ? data.error : '';
      throw new Error(errors[code] || 'تعذر تنفيذ الطلب الآمن.');
    }
    return data;
  }

  async function generateManusResult(input: WorkerAIRequest): Promise<ManusTaskResult> {
    const created = await request('/api/manus/create', {
      method: 'POST',
      body: JSON.stringify({
        systemPrompt: input.systemPrompt,
        userPrompt: input.userPrompt,
        jsonMode: input.jsonMode === true,
        webSearch: input.webSearch === true,
        analysisDepth: input.analysisDepth === 'deep' ? 'deep' : 'balanced',
        taskType: input.taskType || 'ai',
        ...(Array.isArray(input.images) && input.images.length ? { images: input.images } : {}),
      }),
    }) as { jobId?: unknown };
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
        if (text.trim() || images.length) return { text, images };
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
        providerConfigured: boolean; modelConfigured: boolean; settingsReady: boolean;
        allowedModels: string[]; currentModel: string;
      };
      manusConfigured = result.manusConfigured === true;
      const manusVerification = ['valid', 'invalid', 'unavailable', 'missing'].includes(String(result.manusVerification))
        ? result.manusVerification as 'valid' | 'invalid' | 'unavailable' | 'missing'
        : manusConfigured ? 'valid' : 'missing';
      return { ...result, manusVerification };
    },
    async saveModel(model) {
      await request('/api/admin/settings', { method: 'POST', body: JSON.stringify({ model }) });
    },
  };
}

const configuredUrl = String(import.meta.env.VITE_WORKER_URL || '').trim();
export const workerAI = createWorkerAIClient(configuredUrl);
