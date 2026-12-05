import { adjustRangesAfterEdit, findActiveRange, type EditorRange } from './editor/ranges';
import { workerAI } from './ai/worker-client';
import { normalizeArticleSections, normalizeArticleTitle, normalizeHeadingText } from './ai/article-section-policy';
import { analyzeArticleHtml, analyzeArticleSections } from './ai/article-output';
import './prompts/index.js';
import { installArticleAssistant } from './ai/article-assistant';
import { installConversationChat } from './ai/conversation-chat';
import { installMediaTools } from './ai/media-tools';
import { installModalDensity } from './ui/modal-density';
import { installConfirmDialog } from './ui/confirm-dialog';
import { installInterfaceLanguage } from './i18n';
import { installApplication } from './pwa';
import { installPullToRefresh } from './ui/pull-to-refresh';
import { installGenerationLog } from './ui/generation-log';
import { installNewsAutomationDashboard } from './ui/news-automation-dashboard';

export interface WorkerAIRequest {
  systemPrompt: string;
  userPrompt: string;
  requestId?: string;
  model?: string;
  providerId?: string;
  jsonMode?: boolean;
  maxTokens?: number;
  temperature?: number;
  webSearch?: boolean;
  analysisDepth?: 'balanced' | 'deep';
  taskType?: 'article' | 'chat' | 'assistant' | 'image' | 'ai';
  images?: Array<{ dataUrl: string; name: string; mimeType: string }>;
  onProgress?: (message: string) => void;
}

declare global {
  interface Window {
    ModweebEditorRanges: {
      adjustAfterEdit: typeof adjustRangesAfterEdit;
      findActive: typeof findActiveRange;
    };
    modweebWorkerAI?: {
      configured: boolean;
      manusConfigured: boolean | null;
      workersAiConfigured?: boolean;
      workersAiReady?: boolean;
      workersAiTestedModel?: string;
      generate: (request: WorkerAIRequest) => Promise<string>;
      generateManus: (request: WorkerAIRequest) => Promise<string>;
      generateManusResult: (request: WorkerAIRequest) => Promise<{
        text: string;
        images: Array<{ filename: string; contentType: 'image/png' | 'image/jpeg' | 'image/webp'; url: string }>;
      }>;
      generateWorkersAI: (request: WorkerAIRequest) => Promise<{ text: string; model: string }>;
      adminStatus: () => Promise<unknown>;
      saveModel: (model: string) => Promise<void>;
      saveWorkersAIModel: (model: string) => Promise<void>;
      testWorkersAI: (model?: string) => Promise<{ ok: boolean; model: string }>;
      getManusUsage: () => Promise<Record<string, unknown>>;
      getProviderUsage: () => Promise<Record<string, unknown>>;
      getProviderStatus: () => Promise<{ vaultConfigured: boolean; providers: Record<string, boolean> }>;
      migrateProviderKeys: (keys: Record<string, string>) => Promise<{ saved: string[]; count: number }>;
      removeProviderKey: (providerId: string) => Promise<void>;
      providerModels: (providerId: string) => Promise<Array<{ id: string; name: string }>>;
      generateProvider: (input: {
        providerId: string; requestId?: string; operation?: 'chat' | 'responses'; systemPrompt: string; userPrompt: string; model: string;
        jsonMode?: boolean; maxTokens?: number; temperature?: number; webSearch?: boolean; analysisDepth?: 'balanced' | 'deep';
        images?: Array<{ dataUrl: string; name?: string; mimeType: string }>;
      }) => Promise<{ text: string; sources: Array<{ title: string; url: string }>; usage: Record<string, unknown>; usageTracked: boolean }>;
    };
    modweebPrompts?: Record<string, unknown>;
    modweebNormalizeArticleSections?: typeof normalizeArticleSections;
    modweebNormalizeArticleTitle?: typeof normalizeArticleTitle;
    modweebNormalizeHeadingText?: typeof normalizeHeadingText;
    modweebAnalyzeArticleHtml?: typeof analyzeArticleHtml;
    modweebAnalyzeArticleSections?: typeof analyzeArticleSections;
  }
}

// Compatibility bridge: the editor is still being migrated from classic scripts;
// pure selection logic lives in a typed, independently tested module.
window.ModweebEditorRanges = {
  adjustAfterEdit: adjustRangesAfterEdit,
  findActive: findActiveRange,
};
window.modweebWorkerAI = workerAI;
installNewsAutomationDashboard(workerAI);
(window as any).modweebAI?.refreshModeUI?.();
window.modweebNormalizeArticleSections = normalizeArticleSections;
window.modweebNormalizeArticleTitle = normalizeArticleTitle;
window.modweebNormalizeHeadingText = normalizeHeadingText;
window.modweebAnalyzeArticleHtml = analyzeArticleHtml;
window.modweebAnalyzeArticleSections = analyzeArticleSections;

const providerNames: Record<string, string> = {
  openai: 'OpenAI', gemini: 'Gemini', claude: 'Claude', openrouter: 'OpenRouter', groq: 'Groq', mistral: 'Mistral', deepseek: 'DeepSeek',
};
const formatNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat('ar').format(value) : '—';

const generationModeLabels: Record<string, string> = {
  cloud: 'مزوّد API', worker: 'Worker', 'workers-ai': 'Workers AI', manus: 'Manus Lite', puter: 'Puter',
};
function updateGenerationSummary(): void {
  const select = (id: string) => document.getElementById(id) as HTMLSelectElement | null;
  const mode = select('aiGenerationMode')?.value || 'puter';
  const size = select('aiSize');
  const language = select('aiLanguage');
  const modeLabel = document.getElementById('aiSummaryMode');
  const sizeLabel = document.getElementById('aiSummarySize');
  const languageLabel = document.getElementById('aiSummaryLang');
  if (modeLabel) modeLabel.textContent = generationModeLabels[mode] || mode;
  if (sizeLabel) sizeLabel.textContent = (size?.selectedOptions[0]?.textContent || 'متوسط').split('(')[0].trim();
  if (languageLabel) languageLabel.textContent = language?.value === 'en' ? 'English' : 'عربي';
}
['aiSize', 'aiLanguage'].forEach((id) => {
  document.getElementById(id)?.addEventListener('change', updateGenerationSummary);
});
updateGenerationSummary();

function updateProviderVaultStatus(vaultConfigured: boolean, providers: Record<string, boolean> = {}): void {
  const status = document.getElementById('aiProviderVaultStatus');
  const button = document.getElementById('aiMigrateProviderKeysButton') as HTMLButtonElement | null;
  const count = Object.values(providers).filter(Boolean).length;
  if (status) status.textContent = !workerAI.configured ? 'الخادم غير مضبوط'
    : !vaultConfigured ? 'سر التشفير غير مهيأ في Worker'
      : `الخزنة جاهزة — ${formatNumber(count)} مفاتيح محفوظة`;
  if (button) button.disabled = !workerAI.configured || !vaultConfigured || button.dataset.busy === 'true';
}

async function refreshUsagePanel(): Promise<void> {
  const output = document.getElementById('aiUsageSummary');
  const button = document.getElementById('aiUsageRefreshButton') as HTMLButtonElement | null;
  if (!output) return;
  if (!workerAI.configured) { output.textContent = 'الخادم الآمن غير مضبوط.'; return; }
  if (button) button.disabled = true;
  output.textContent = 'جارٍ جلب الرصيد الرسمي وسجل الاستهلاك…';
  try {
    const [manusResult, providerResult] = await Promise.allSettled([workerAI.getManusUsage(), workerAI.getProviderUsage()]);
    const lines: string[] = [];
    if (manusResult.status === 'fulfilled') {
      const data = manusResult.value as any;
      const balance = data.balance || {};
      const app = data.appUsage || {};
      lines.push(`Manus — الرصيد القابل للصرف رسميًا: ${formatNumber(balance.totalCredits)} نقطة.`);
      lines.push(`تفصيل الرصيد: مجاني ${formatNumber(balance.freeCredits)} · دوري ${formatNumber(balance.periodicCredits)} · إضافي ${formatNumber(balance.addonCredits)} · فعالية ${formatNumber(balance.eventCredits)} · تحديث ${formatNumber(balance.refreshCredits)}.`);
      lines.push(`استهلاك مهام الأداة المسجّلة: ${formatNumber(app.netConsumedCredits)} صافيًا (إجمالي ${formatNumber(app.grossConsumedCredits)}، مسترد ${formatNumber(app.refundedCredits)}). السجل ${app.historyComplete === true ? 'مكتمل ضمن المهام المسجلة' : 'قد يكون جزئيًا/محدود الصفحات'}.`);
      lines.push('لا يؤكد التوثيق أن مهام API بملف Lite تستخدم رصيد التحديث المجاني اليومي.');
    } else {
      lines.push(`تعذر جلب رصيد Manus: ${manusResult.reason instanceof Error ? manusResult.reason.message : 'خطأ اتصال أو إعداد'}`);
    }
    if (providerResult.status === 'fulfilled') {
      const data = providerResult.value as any;
      const providers = data.providers && typeof data.providers === 'object' ? data.providers as Record<string, any> : {};
      const entries = Object.entries(providers).filter(([, usage]) => usage && typeof usage === 'object' && Number(usage.requests) > 0);
      if (entries.length) {
        lines.push('مزودات API — طلبات / رموز خلال آخر 90 يومًا:');
        for (const [id, usage] of entries) lines.push(`• ${providerNames[id] || id}: ${formatNumber(usage.requests)} طلب، ${formatNumber(usage.totalTokens)} رمز${Number(usage.unknownTokenCounts) ? `؛ عدّاد الرموز غير متاح لـ${formatNumber(usage.unknownTokenCounts)} طلب` : ''}.`);
      } else lines.push('مزودات API: لا توجد طلبات مسجّلة بعد نقل المفاتيح إلى Worker.');
      lines.push('الرصيد المتبقي والتكلفة الفعلية لمزودي API: غير متاحين من هذه الواجهة، ولا تعرض الأداة تقديرًا ماليًا.');
      if (data.truncated === true) lines.push('تنبيه: سجل المزودات بلغ حد الصفحات؛ الأرقام قد لا تشمل كل مدة الـ90 يومًا.');
    } else {
      lines.push('تعذر جلب عدادات مزودي API من الخادم.');
    }
    lines.push(`آخر تحديث: ${new Date().toLocaleString('ar')}.`);
    output.textContent = lines.join('\n');
  } finally {
    if (button) button.disabled = false;
  }
}

document.getElementById('aiUsageRefreshButton')?.addEventListener('click', () => { void refreshUsagePanel(); });
document.getElementById('aiMigrateProviderKeysButton')?.addEventListener('click', async () => {
  const button = document.getElementById('aiMigrateProviderKeysButton') as HTMLButtonElement | null;
  const status = document.getElementById('aiProviderVaultStatus');
  const agentVault = (window as any).modweebAgent;
  if (!button || !status) return;
  if (!workerAI.configured) { status.textContent = 'الخادم الآمن غير مضبوط.'; return; }
  if (!agentVault || typeof agentVault.getKey !== 'function') { status.textContent = 'افتح الخزنة المحلية وسجّل الدخول إليها أولاً.'; return; }
  button.dataset.busy = 'true';
  button.disabled = true;
  status.textContent = 'جارٍ نقل المفاتيح المشفرة إلى Cloudflare…';
  const keys: Record<string, string> = {};
  try {
    const remote = await workerAI.getProviderStatus();
    if (!remote.vaultConfigured) throw new Error('سر التشفير غير مهيأ في Worker؛ لم تُرسل المفاتيح.');
    for (const providerId of Object.keys(providerNames)) {
      const value = await agentVault.getKey(providerId);
      if (typeof value === 'string' && value.trim()) keys[providerId] = value;
    }
    if (!Object.keys(keys).length) throw new Error('لم تُعثر على مفاتيح محلية محفوظة؛ افتح الخزنة وتأكد من وجودها قبل النقل.');
    const result = await workerAI.migrateProviderKeys(keys);
    const checked = await workerAI.getProviderStatus();
    await (window as any).modweebAI?.refreshProviderVault?.();
    updateProviderVaultStatus(checked.vaultConfigured, checked.providers);
    status.textContent = `تم نقل ${formatNumber(result.count)} مفاتيح. بقيت النسخة المحلية كما هي احتياطًا؛ لا تحذفها قبل اختبار النماذج من الخادم.`;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'تعذر نقل المفاتيح.';
  } finally {
    for (const providerId of Object.keys(keys)) keys[providerId] = '';
    button.dataset.busy = 'false';
    button.disabled = false;
  }
});

document.getElementById('aiWorkerStatusButton')?.addEventListener('click', async () => {
  const status = document.getElementById('aiWorkerStatus');
  const button = document.getElementById('aiWorkerStatusButton') as HTMLButtonElement | null;
  const modelSelect = document.getElementById('aiWorkerModelSelect') as HTMLSelectElement | null;
  const saveButton = document.getElementById('aiWorkerSaveModelButton') as HTMLButtonElement | null;
  if (!status || !button) return;
  (window.modweebWorkerAI as any).providerReady = false;
  (window as any).modweebAI?.refreshModeUI?.();
  if (!workerAI.configured) {
    status.textContent = 'غير مضبوط — لم يُحدد عنوان Worker عبر VITE_WORKER_URL.';
    return;
  }
  button.disabled = true;
  status.textContent = 'جارٍ التحقق من جلسة Cloudflare Access وإعدادات الخادم…';
  try {
    const result = await workerAI.adminStatus() as {
      authenticated?: boolean;
      email?: string;
      providerConfigured?: boolean;
      providerVaultConfigured?: boolean;
      providerKeys?: Record<string, boolean>;
      modelConfigured?: boolean;
      manusConfigured?: boolean;
      manusVerification?: 'valid' | 'invalid' | 'unavailable' | 'missing';
      settingsReady?: boolean;
      allowedModels?: string[];
      currentModel?: string;
      workersAiConfigured?: boolean;
      workersAiSettingsAvailable?: boolean;
      workersAiModels?: string[];
      workersAiCurrentModel?: string;
    };
    (window.modweebWorkerAI as any).providerReady = result.authenticated === true
      && result.providerConfigured === true;
    (window.modweebWorkerAI as any).workersAiConfigured = result.workersAiConfigured === true;
    (window.modweebWorkerAI as any).workersAiReady = false;
    (window.modweebWorkerAI as any).workersAiTestedModel = '';
    (window as any).modweebAI?.refreshModeUI?.();
    updateProviderVaultStatus(result.providerVaultConfigured === true, result.providerKeys || {});
    if (modelSelect && Array.isArray(result.allowedModels)) {
      modelSelect.replaceChildren();
      for (const model of result.allowedModels) {
        const option = document.createElement('option');
        option.value = model;
        option.textContent = model;
        modelSelect.appendChild(option);
      }
      modelSelect.value = result.currentModel || result.allowedModels[0] || '';
      modelSelect.disabled = result.allowedModels.length === 0;
      if (saveButton) saveButton.disabled = result.allowedModels.length === 0;
    }
    const workersModelSelect = document.getElementById('aiWorkersAIModelSelect') as HTMLSelectElement | null;
    const workersSaveButton = document.getElementById('aiWorkersAISaveButton') as HTMLButtonElement | null;
    const workersStatus = document.getElementById('aiWorkersAIStatus');
    if (workersModelSelect && Array.isArray(result.workersAiModels)) {
      workersModelSelect.replaceChildren();
      for (const model of result.workersAiModels) {
        const option = document.createElement('option');
        option.value = model;
        option.textContent = model;
        workersModelSelect.appendChild(option);
      }
      workersModelSelect.value = result.workersAiCurrentModel || result.workersAiModels[0] || '';
      workersModelSelect.disabled = result.workersAiConfigured !== true || result.workersAiModels.length === 0;
      if (workersSaveButton) workersSaveButton.disabled = workersModelSelect.disabled || result.workersAiSettingsAvailable !== true;
    }
    if (workersStatus) workersStatus.textContent = result.workersAiConfigured === true
      ? result.workersAiSettingsAvailable === true
        ? 'Binding والنماذج مهيأة؛ اختبر النموذج قبل الاستخدام.'
        : 'Workers AI متاح بالنموذج الافتراضي؛ تخزين اختيار نموذج افتراضي يتطلب ربط KV.'
      : 'Workers AI غير مهيأ في Worker.';
    const workersOption = document.getElementById('workersAiGenerationMode') as HTMLOptionElement | null;
    if (workersOption) {
      workersOption.disabled = result.workersAiConfigured !== true;
      workersOption.textContent = result.workersAiConfigured === true
        ? 'Cloudflare Workers AI — اختبر النموذج قبل الاستخدام'
        : 'Cloudflare Workers AI — غير مهيأ';
    }
    const manusOption = document.getElementById('manusGenerationMode') as HTMLOptionElement | null;
    if (manusOption) {
      manusOption.disabled = result.manusConfigured !== true;
      manusOption.textContent = result.manusConfigured
        ? 'Manus Lite عبر Worker — جاهز'
        : result.manusVerification === 'invalid'
          ? 'Manus Lite عبر Worker — بيانات الاعتماد غير صالحة'
          : result.manusVerification === 'unavailable'
            ? 'Manus Lite عبر Worker — تعذّر التحقق'
            : 'Manus Lite عبر Worker — غير مهيأ';
    }
    (window as any).modweebAI?.refreshModeUI?.();
    const selectedMode = document.getElementById('aiGenerationMode') as HTMLSelectElement | null;
    if (result.manusConfigured !== true && selectedMode?.value === 'manus') {
      (window as any).modweebAI?.setGenerationMode('worker');
      status.textContent = result.manusVerification === 'invalid'
        ? 'رفض Manus المفتاح المحفوظ في Cloudflare Worker. تحقق من صلاحية السر دون مشاركته في المحادثة.'
        : result.manusVerification === 'unavailable'
          ? 'تعذر التحقق من Manus الآن؛ تأكد من الاتصال وحالة الخدمة ثم أعد التحقق.'
          : 'الخادم متاح، لكن Manus غير مهيأ؛ تحقق من إضافة MANUS_API_KEY كسرّ ومن ربط KV ومحدد المعدل.';
      return;
    }
    const modeLabels: Record<string, string> = {
      cloud: 'مزود API بمفتاحك',
      worker: 'API عام عبر Worker',
      'workers-ai': 'Cloudflare Workers AI',
      manus: 'Manus Lite عبر Worker',
      puter: 'Puter',
    };
    const activeMode = selectedMode?.value || '';
    const modeName = modeLabels[activeMode] || 'غير محدد';
    const vaultProviderReady = result.providerVaultConfigured === true
      && Object.values(result.providerKeys || {}).some((available) => available === true);
    const providerStatus = result.providerConfigured
      ? 'مزود API العام مهيأ'
      : vaultProviderReady
        ? 'مفتاح مزود محفوظ في خزنة Cloudflare لمسار المزوّد المباشر'
        : 'لا يوجد مزود API مهيأ في Worker (لا يلزم لـManus Lite أو Workers AI)';
    const apiModelStatus = result.modelConfigured && result.currentModel
      ? `نموذج API العام: ${result.currentModel} (ليس نموذج Manus)`
      : 'نموذج API العام غير محدد';
    if (!result.authenticated) {
      status.textContent = 'لم يؤكد الخادم صلاحية الحساب.';
    } else if (result.manusConfigured && activeMode !== 'manus') {
      status.textContent = `تم التحقق من ${result.email || 'الحساب'} — Manus Lite مهيأ لكنه غير مختار. الوضع الحالي: ${modeName}. Workers AI ${result.workersAiConfigured ? 'مهيأ' : 'غير مهيأ'}؛ ${providerStatus}؛ ${apiModelStatus}.`;
    } else {
      status.textContent = `تم التحقق من ${result.email || 'الحساب'} — Manus Lite ${result.manusConfigured ? 'مهيأ ومحدد' : 'غير مهيأ'}؛ Workers AI ${result.workersAiConfigured ? 'مهيأ' : 'غير مهيأ'}؛ ${providerStatus}؛ ${apiModelStatus}.`;
    }
    void refreshUsagePanel();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'تعذر التحقق من الخادم.';
  } finally {
    button.disabled = false;
  }
});

document.getElementById('aiWorkerSaveModelButton')?.addEventListener('click', async () => {
  const status = document.getElementById('aiWorkerStatus');
  const select = document.getElementById('aiWorkerModelSelect') as HTMLSelectElement | null;
  const button = document.getElementById('aiWorkerSaveModelButton') as HTMLButtonElement | null;
  if (!status || !select || !button || !select.value) return;
  button.disabled = true;
  status.textContent = 'جارٍ حفظ النموذج الافتراضي…';
  try {
    await workerAI.saveModel(select.value);
    status.textContent = 'تم حفظ النموذج الافتراضي على الخادم.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'تعذر حفظ النموذج.';
  } finally {
    button.disabled = false;
  }
});

document.getElementById('aiWorkersAITestButton')?.addEventListener('click', async () => {
  const status = document.getElementById('aiWorkersAIStatus');
  const button = document.getElementById('aiWorkersAITestButton') as HTMLButtonElement | null;
  const select = document.getElementById('aiWorkersAIModelSelect') as HTMLSelectElement | null;
  if (!status || !button || !select) return;
  button.disabled = true;
  status.textContent = 'جارٍ اختبار inference من خلال Workers AI…';
  try {
    const result = await workerAI.testWorkersAI(select.value || undefined);
    if (select.value !== result.model) throw new Error('تغيّر النموذج أثناء الاختبار؛ أعد الاختبار على النموذج المحدد حالياً.');
    (window.modweebWorkerAI as any).workersAiReady = true;
    (window.modweebWorkerAI as any).workersAiTestedModel = result.model;
    const option = document.getElementById('workersAiGenerationMode') as HTMLOptionElement | null;
    if (option) { option.disabled = false; option.textContent = 'Cloudflare Workers AI — جاهز'; }
    (window as any).modweebAI?.refreshModeUI?.();
    status.textContent = `نجح اختبار الاتصال بالنموذج ${result.model}.`;
  } catch (error) {
    (window.modweebWorkerAI as any).workersAiReady = false;
    (window.modweebWorkerAI as any).workersAiTestedModel = '';
    const option = document.getElementById('workersAiGenerationMode') as HTMLOptionElement | null;
    if (option) { option.disabled = true; option.textContent = 'Cloudflare Workers AI — تعذر الاختبار'; }
    (window as any).modweebAI?.refreshModeUI?.();
    status.textContent = error instanceof Error ? error.message : 'تعذر اختبار Workers AI.';
  } finally {
    button.disabled = false;
  }
});

document.getElementById('aiWorkersAISaveButton')?.addEventListener('click', async () => {
  const status = document.getElementById('aiWorkersAIStatus');
  const button = document.getElementById('aiWorkersAISaveButton') as HTMLButtonElement | null;
  const select = document.getElementById('aiWorkersAIModelSelect') as HTMLSelectElement | null;
  if (!status || !button || !select || !select.value) return;
  button.disabled = true;
  status.textContent = 'جارٍ حفظ النموذج الافتراضي على الخادم…';
  try {
    await workerAI.saveWorkersAIModel(select.value);
    status.textContent = `حُفظ النموذج الافتراضي: ${select.value}. أعد اختبار الاتصال قبل استخدامه.`;
    (window.modweebWorkerAI as any).workersAiReady = false;
    (window.modweebWorkerAI as any).workersAiTestedModel = '';
    const option = document.getElementById('workersAiGenerationMode') as HTMLOptionElement | null;
    if (option) { option.disabled = true; option.textContent = 'Cloudflare Workers AI — اختبر الاتصال أولاً'; }
    (window as any).modweebAI?.refreshModeUI?.();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'تعذر حفظ النموذج.';
  } finally {
    button.disabled = false;
  }
});

document.getElementById('aiWorkersAIModelSelect')?.addEventListener('change', () => {
  (window.modweebWorkerAI as any).workersAiReady = false;
  (window.modweebWorkerAI as any).workersAiTestedModel = '';
  const option = document.getElementById('workersAiGenerationMode') as HTMLOptionElement | null;
  if (option) { option.disabled = true; option.textContent = 'Cloudflare Workers AI — اختبر الاتصال أولاً'; }
  const status = document.getElementById('aiWorkersAIStatus');
  if (status) status.textContent = 'تغيّر النموذج؛ اختبر الاتصال به قبل الاستخدام.';
  (window as any).modweebAI?.refreshModeUI?.();
});

const requiredLegacyScripts = [
  './assets/js/legacy/10-app-core.js',
  './assets/js/legacy/20-editor-and-integrations.js',
];

window.addEventListener('DOMContentLoaded', () => {
  const missing = requiredLegacyScripts.filter((path) => {
    const absolute = new URL(path, document.baseURI);
    return ![...document.scripts].some((script) => {
      if (!script.src) return false;
      const actual = new URL(script.src);
      return actual.origin === absolute.origin && actual.pathname === absolute.pathname;
    });
  });
  if (missing.length > 0) {
    console.error('Article Generator failed to load required modules:', missing);
  }
});

export type { EditorRange };


// Consolidate related workflows into their owning sheets while preserving
// the existing credential widgets and event handlers (no duplicate controls).
const byId = (id: string) => document.getElementById(id);
const movePanel = (sourceSelector: string, target: HTMLElement | null) => {
  const source = document.querySelector<HTMLElement>(sourceSelector);
  if (source && target) target.appendChild(source);
  return source;
};

const aiSettingsPanel = byId('aiSettingsPanel');
const aiSettingsSource = byId('aiAgentSheet');
movePanel('#aiAgentSheet > .sheet-body', aiSettingsPanel);
movePanel('#aiAgentSheet > .sheet-footer', aiSettingsPanel);
aiSettingsSource?.remove();

const bloggerSettingsPanel = byId('bloggerSettingsPanel');
const bloggerSettingsSource = byId('bloggerSettingsSheet');
movePanel('#bloggerSettingsSheet > .sheet-body', bloggerSettingsPanel);
movePanel('#bloggerSettingsSheet > .sheet-footer', bloggerSettingsPanel);
bloggerSettingsSource?.remove();

const keywordPanel = byId('seoKeywordPanel');
const keywordHost = byId('seoKeywordHost');
if (keywordPanel && keywordHost) keywordHost.appendChild(keywordPanel);

function selectTab(buttonSelector: string, activeButton: HTMLElement | null, panelSelector: string, activePanel: HTMLElement | null): void {
  document.querySelectorAll<HTMLElement>(buttonSelector).forEach((button) => {
    const active = button === activeButton;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll<HTMLElement>(panelSelector).forEach((panel) => {
    panel.classList.toggle('active', panel === activePanel);
    if (panel === activePanel) panel.removeAttribute('hidden');
    else panel.setAttribute('hidden', '');
  });
}

function syncProviderSettings(): void {
  const mode = (byId('aiGenerationMode') as HTMLSelectElement | null)?.value || 'puter';
  const isCloud = mode === 'cloud';
  const isWorkersAI = mode === 'workers-ai';
  const isWorker = mode === 'worker' || mode === 'manus' || isWorkersAI;
  const isManus = mode === 'manus';
  const isPuter = mode === 'puter';
  const visible = (id: string, show: boolean) => {
    const el = byId(id);
    if (el) {
      el.hidden = !show;
      if (show && el instanceof HTMLDetailsElement) el.open = true;
    }
  };
  visible('aiCloudProviderPanel', isCloud);
  visible('aiPuterPanel', isPuter);
  visible('aiWorkerPanel', isWorker);
  // Provider keys belong to the cloud route only; Manus Lite and Workers AI use server-side secrets.
  visible('aiCloudKeysPanel', isCloud);
  ['aiagentSaveBtn', 'aiagentTestBtn', 'aiagentClearBtn'].forEach((id) => visible(id, isCloud));
  const title = byId('aiGenerationSettingsTitle');
  if (title) title.textContent = isCloud ? 'مزوّد API والنموذج' : isManus ? 'Manus Lite عبر الخادم' : isWorkersAI ? 'Cloudflare Workers AI' : isWorker ? 'API عام عبر Worker' : 'نموذج Puter';
  visible('aiWorkersAISettings', isWorkersAI);
}

(window as any).setAIPopupTab = (name: 'generate' | 'settings') => {
  const panel = byId(name === 'settings' ? 'aiSettingsPanel' : 'aiGeneratePanel');
  selectTab('.ai-popup-tab', null, '.ai-popup-panel', panel);
  const footer = byId('aiGenerateFooter');
  if (footer) footer.hidden = name !== 'generate';
  const keyButton = byId('aiSettingsToggle');
  if (keyButton) keyButton.setAttribute('aria-pressed', String(name === 'settings'));
  if (name === 'settings') syncProviderSettings();
  (window as any)._aiPopupTab = name;
};
const aiSettingsToggle = byId('aiSettingsToggle') as HTMLButtonElement | null;
aiSettingsToggle?.addEventListener('click', (event) => {
  event.preventDefault();
  if ((window as any)._aiPopupTab === 'settings') {
    (window as any).setAIPopupTab('generate');
    return;
  }
  if (typeof (window as any).openAgent === 'function') (window as any).openAgent();
  else (window as any).setAIPopupTab('settings');
});
(window as any).aiHeaderBack = () => (window as any).setAIPopupTab('generate');
document.getElementById('aiGenerationMode')?.addEventListener('change', () => {
  updateGenerationSummary();
  if ((window as any)._aiPopupTab === 'settings') syncProviderSettings();
});

(window as any).openBloggerSettingsFromPublish = () => {
  const sheet = byId('bloggerPublishSheet');
  if (!sheet?.classList.contains('show')) (window as any).openSheet?.('bloggerPublishSheet');
  if (typeof (window as any).openBloggerSettings === 'function') return (window as any).openBloggerSettings();
  (window as any).setBloggerPublishTab('settings');
};
(window as any).setBloggerPublishTab = (name: 'compose' | 'settings') => {
  const panel = byId(name === 'settings' ? 'bloggerSettingsPanel' : 'bloggerComposePanel');
  selectTab('.blogger-publish-tab', null, '.blogger-publish-panel', panel);
  const footer = byId('bloggerComposeFooter');
  if (footer) footer.hidden = name !== 'compose';
  const keyButton = byId('bloggerHeaderSettingsBtn');
  if (keyButton) keyButton.setAttribute('aria-pressed', String(name === 'settings'));
  const title = byId('bloggerPublishTitle');
  if (title) title.textContent = name === 'settings' ? 'إعدادات بلوجر وربط المدونة' : 'نشر إلى بلوجر';
  (window as any)._bloggerPublishTab = name;
};
const bloggerHeaderSettingsToggle = byId('bloggerHeaderSettingsBtn') as HTMLButtonElement | null;
bloggerHeaderSettingsToggle?.addEventListener('click', (event) => {
  event.preventDefault();
  if ((window as any)._bloggerPublishTab === 'settings') {
    (window as any).setBloggerPublishTab('compose');
    return;
  }
  if (typeof (window as any).openBloggerSettings === 'function') void (window as any).openBloggerSettings();
  else (window as any).setBloggerPublishTab('settings');
});
(window as any).bloggerHeaderBack = () => (window as any).setBloggerPublishTab('compose');

(window as any).setSmartAssistantTab = (name: 'assistant' | 'edit' | 'outline' | 'chat', activeButton?: HTMLElement | null) => {
  const panels: Record<string, string> = { assistant: 'smartGeneratePanel', edit: 'smartEditPanel', outline: 'smartOutlinePanel', chat: 'smartChatPanel' };
  const button = activeButton || document.querySelector<HTMLElement>(`.smart-assistant-tab[onclick*="'${name}'"]`);
  const panel = byId(panels[name]);
  selectTab('.smart-assistant-tab', button, '.smart-assistant-panel', panel);
  const tabs = document.querySelector<HTMLElement>('.smart-assistant-tabs');
  if (tabs) tabs.hidden = name === 'outline';
  const back = byId('smartHeaderBack');
  if (back) back.hidden = name !== 'edit';
  const footer = byId('smartGenerateFooter');
  if (footer) { footer.hidden = false; footer.dataset.mode = name; }
  const lastResult = (window as any)._smartLastResult || {};
  const resultMatchesTab = name === 'edit'
    ? lastResult.mode === 'edit'
    : name === 'assistant' && lastResult.mode === 'assistant' && !!lastResult.html;
  const resultPreview = byId('smartResultPreview');
  if (resultPreview && name !== 'outline') resultPreview.style.display = resultMatchesTab ? 'block' : 'none';
  const generateHidden = name === 'chat';
  const insertMode = byId('smartInsertMode');
  const insertLabel = document.querySelector<HTMLElement>('.smart-insert-mode-label');
  const outputOptions = document.querySelector<HTMLElement>('.smart-output-options');
  if (insertMode) insertMode.hidden = name !== 'assistant';
  if (insertLabel) insertLabel.hidden = name !== 'assistant';
  if (outputOptions) outputOptions.hidden = name !== 'assistant';
  const generateButton = byId('smartGenBtn');
  if (generateButton) generateButton.textContent = name === 'edit' ? 'إنشاء التعديل' : name === 'outline' ? 'اقتراح مخطط' : 'توليد';
  if (generateButton) generateButton.hidden = generateHidden;
  const insertButton = byId('smartInsertBtn');
  if (insertButton) {
    insertButton.textContent = name === 'edit' ? 'تطبيق التعديل' : name === 'outline' ? 'اعتماد المخطط' : 'إدراج';
    insertButton.setAttribute('aria-label', name === 'outline' ? 'اعتماد المخطط لاستخدامه عند توليد المقال' : name === 'edit' ? 'تطبيق التعديل على المقال' : 'إدراج النتيجة في المحرر');
    const hasOutline = name === 'outline' && !!(window as any)._articleOutlineDraft;
    const hasResult = name === 'edit'
      ? lastResult.mode === 'edit'
      : name === 'outline'
        ? hasOutline
        : lastResult.mode === 'assistant' && !!lastResult.html;
    insertButton.style.display = !generateHidden && hasResult ? 'inline-flex' : 'none';
  }
  const copyButton = byId('smartCopyBtn');
  if (copyButton) {
    const hasCopyableResult = name === 'outline'
      ? !!(window as any)._articleOutlineDraft
      : name === 'edit'
        ? lastResult.mode === 'edit'
        : lastResult.mode === 'assistant' && !!lastResult.html;
    copyButton.style.display = !generateHidden && hasCopyableResult ? 'inline-flex' : 'none';
  }
  // Keep the one result/progress component visible in the active work panel.
  if (panel) {
    const progress = byId('smartProgressBar');
    const result = byId('smartResultPreview');
    if (progress) panel.appendChild(progress);
    if (result && name !== 'outline') panel.appendChild(result);
  }
  const type = (byId('aiArticleType') as HTMLSelectElement | null)?.selectedOptions[0]?.textContent || '';
  const size = (byId('aiSize') as HTMLSelectElement | null)?.selectedOptions[0]?.textContent || '';
  const language = (byId('aiLanguage') as HTMLSelectElement | null)?.selectedOptions[0]?.textContent || '';
  const context = byId('articleOutlineContext');
  if (context) {
    const translate = (text: string) => (window as any).modweebI18n?.translate?.(text) || text;
    context.textContent = `${translate('إعدادات المقال الحالية:')} ${type} · ${size} · ${language}. ${translate('يمكن تعديلها من نافذة التوليد قبل إنشاء المقال.')}`;
  }
  (window as any)._smartAssistantMode = name;
  if (name === 'chat') (window as any).modweebRefreshSmartChatShortcuts?.();
};
(window as any).smartHeaderBack = () => (window as any).setSmartAssistantTab('assistant');
(window as any).openSmartAssistant = (name: 'assistant' | 'edit' | 'outline' | 'chat' = 'assistant') => {
  (window as any).openSheet?.('smartAssistantSheet');
  (window as any).setSmartAssistantTab(name);
  const topic = (byId('aiTopic') as HTMLInputElement | null)?.value || (byId('aiMainKeyword') as HTMLInputElement | null)?.value || '';
  const context = byId('smartContextTopic') as HTMLInputElement | null;
  if (context && !context.value) context.value = topic;
  if (name === 'edit') {
    const instruction = byId('smartEditPrompt') as HTMLTextAreaElement | null;
    const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
    if (instruction && !instruction.value && editor?.selectionStart !== editor?.selectionEnd) instruction.value = 'عدّل الجزء المحدد مع الحفاظ على معناه وتنسيقه.';
  }
  if (name === 'outline') {
    const outlineTopic = byId('articleOutlineTopic') as HTMLInputElement | null;
    const outlineKeyword = byId('articleOutlineKeyword') as HTMLInputElement | null;
    const mainTopic = (byId('aiTopic') as HTMLInputElement | null)?.value.trim() || '';
    const mainKeyword = (byId('aiMainKeyword') as HTMLInputElement | null)?.value.trim() || '';
    if (outlineTopic) outlineTopic.value = mainTopic || mainKeyword;
    if (outlineKeyword) outlineKeyword.value = mainKeyword;
  }
};

(window as any).setSmartAssistantTab('assistant');
(byId('aiGenerationMode') as HTMLSelectElement | null)?.addEventListener('change', syncProviderSettings);
syncProviderSettings();

(window as any).seoSwitchInnerTab = (name: 'recommendations' | 'keyword', activeButton?: HTMLElement | null) => {
  const buttons = document.querySelectorAll<HTMLElement>('.seo-inner-tab');
  const button = activeButton || document.querySelector<HTMLElement>(`.seo-inner-tab[onclick*="'${name}'"]`);
  buttons.forEach((item) => {
    const active = item === button;
    item.classList.toggle('active', active);
    item.setAttribute('aria-selected', String(active));
  });
  const recommendations = byId('seoRecommendationsPanel');
  const keyword = byId('seoKeywordHost');
  if (recommendations) {
    recommendations.hidden = name !== 'recommendations';
    recommendations.classList.toggle('active', name === 'recommendations');
  }
  if (keyword) {
    keyword.hidden = name !== 'keyword';
    keyword.classList.toggle('active', name === 'keyword');
  }
};

(window as any).seoDiscoverKeyword = async () => {
  const ai = (window as any).modweebAI;
  const prompts = (window as any).modweebPrompts;
  const field = byId('seoFocusKw') as HTMLInputElement | null;
  const topic = (byId('aiTopic') as HTMLInputElement | null)?.value.trim()
    || (byId('aiMainKeyword') as HTMLInputElement | null)?.value.trim()
    || field?.value.trim() || '';
  if (!topic) { (window as any).modweebShowStatus?.('أدخل موضوعاً أو كلمة أساسية أولاً'); return; }
  if (!ai || !prompts?.keywords) { (window as any).modweebShowStatus?.('تعذّر تهيئة اقتراح الكلمات'); return; }
  const button = document.querySelector<HTMLButtonElement>('.seo-discover-btn');
  if (button) { button.disabled = true; button.textContent = '…'; }
  try {
    const language = (byId('aiLanguage') as HTMLSelectElement | null)?.value || 'ar';
    const { systemPrompt, userPrompt } = prompts.keywords({ topic, language });
    const raw = await ai.call({ systemPrompt, userPrompt, maxTokens: 600, jsonMode: true });
    const data = ai.parseJSON(raw) || {};
    const suggestions: string[] = Array.isArray(data.keywords)
      ? [...new Set<string>(data.keywords.map((value: unknown): string => String(value ?? '').trim()).filter((value: string) => Boolean(value)))]
      : [];
    const suggestion = suggestions[0] || '';
    if (!suggestion) throw new Error('لم يُرجع النموذج اقتراحاً');
    if (field) field.value = suggestion;
    const main = byId('aiMainKeyword') as HTMLInputElement | null;
    if (main) main.value = suggestion;
    const secondary = byId('aiKeywords') as HTMLInputElement | HTMLTextAreaElement | null;
    if (secondary) {
      const combined = [...new Set([...(secondary.value.split(/[,،\n]/).map((item) => item.trim()).filter(Boolean)), ...suggestions.slice(1)])];
      secondary.value = combined.join('، ');
    }
    (window as any).seoAnalyzeKeyword?.();
    (window as any).modweebShowStatus?.('تم تعيين المحورية والعبارات المساعدة. اقتراح لغوي فقط؛ لا يتضمن بيانات حجم بحث من Google');
  } catch (error) {
    (window as any).modweebShowStatus?.(error instanceof Error ? `تعذر الاقتراح: ${error.message}` : 'تعذر الاقتراح');
  } finally {
    if (button) { button.disabled = false; button.textContent = '✦'; }
  }
};
installConfirmDialog();
installArticleAssistant();
installMediaTools();
installConversationChat();
installModalDensity();
installInterfaceLanguage();
installApplication();
installPullToRefresh();
installGenerationLog();

(window as any).__hideArticleBoot?.();
