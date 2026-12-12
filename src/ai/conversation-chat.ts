import { confirmInApp } from '../ui/confirm-dialog';
import { generateImageSource } from './image-engine';
import { buildManusArticleOutline } from './article-assistant-contracts';
import { applyArticlePatchOperations, normalizeArticlePatchOperations } from './article-patch';

type ChatRole = 'user' | 'assistant';
interface ChatSource { title: string; url: string }
interface GeneralChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  createdAt: number;
  sources?: ChatSource[];
  attachmentNames?: string[];
  contextText?: string;
  imageRef?: string;
  imageUrl?: string;
  error?: boolean;
  pendingHtml?: string;
  baseHtml?: string;
  applied?: boolean;
}
interface GeneralChatThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: GeneralChatMessage[];
}
interface GeneralChatStore {
  version: 1;
  activeThreadId: string;
  threads: GeneralChatThread[];
  settings: { analysisDepth: 'balanced' | 'deep'; webSearch: boolean; articleLink: boolean; customInstructions: string };
}
interface PendingAttachment {
  name: string;
  mimeType: string;
  size: number;
  text?: string;
  dataUrl?: string;
  previewUrl?: string;
}

const STORAGE_KEY = 'modweeb.generalChat.v1';
const MAX_THREADS = 24;
const MAX_MESSAGES = 80;
const MAX_MESSAGE_LENGTH = 12_000;
const w = typeof window !== 'undefined' ? window as any : {} as any;
const byId = (id: string) => document.getElementById(id);
const t = (text: string): string => w.modweebI18n?.translate?.(text) || text;
let store: GeneralChatStore = {
  version: 1,
  activeThreadId: '',
  threads: [],
  settings: { analysisDepth: 'balanced', webSearch: false, articleLink: true, customInstructions: '' },
};
let pendingAttachments: PendingAttachment[] = [];
let generatedImages = new Map<string, string>();
let isSending = false;
let isGeneratingImage = false;
let capabilities = { webSearch: false, vision: false, deepReasoning: false };

function makeId(): string {
  return globalThis.crypto?.randomUUID?.() || `chat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function plainText(value: unknown, limit = MAX_MESSAGE_LENGTH): string {
  return String(value ?? '').replace(/\u0000/g, '').slice(0, limit);
}

export function normalizeGeneralChatStore(value: unknown): GeneralChatStore {
  const fallback: GeneralChatStore = {
    version: 1,
    activeThreadId: '',
    threads: [],
    settings: { analysisDepth: 'balanced', webSearch: false, articleLink: true, customInstructions: '' },
  };
  if (!value || typeof value !== 'object') return fallback;
  const input = value as Partial<GeneralChatStore>;
  const settings = input.settings && typeof input.settings === 'object' ? input.settings : fallback.settings;
  const threads = Array.isArray(input.threads) ? input.threads.slice(-MAX_THREADS).map((thread): GeneralChatThread | null => {
    if (!thread || typeof thread !== 'object' || !Array.isArray(thread.messages)) return null;
    const validMessages = thread.messages.slice(-MAX_MESSAGES).flatMap((message): GeneralChatMessage[] => {
      if (!message || (message.role !== 'user' && message.role !== 'assistant')) return [];
      const sources = Array.isArray(message.sources) ? message.sources.flatMap((source): ChatSource[] => {
        try {
          const url = new URL(String(source?.url || ''));
          if (url.protocol !== 'https:') return [];
          return [{ title: plainText(source.title || url.hostname, 180), url: url.href }];
        } catch { return []; }
      }).slice(0, 12) : undefined;
      return [{
        id: plainText(message.id || makeId(), 100),
        role: message.role,
        text: plainText(message.text),
        createdAt: Number.isFinite(message.createdAt) ? Number(message.createdAt) : Date.now(),
        ...(sources?.length ? { sources } : {}),
        ...(Array.isArray(message.attachmentNames) ? { attachmentNames: message.attachmentNames.map((name) => plainText(name, 180)).slice(0, 8) } : {}),
        ...(message.contextText ? { contextText: plainText(message.contextText, 24_000) } : {}),
        ...(message.imageRef ? { imageRef: plainText(message.imageRef, 100) } : {}),
        ...(typeof message.imageUrl === 'string' && /^https:\/\//i.test(message.imageUrl) ? { imageUrl: plainText(message.imageUrl, 2_000) } : {}),
        ...(message.error ? { error: true } : {}),
      }];
    });
    return {
      id: plainText(thread.id || makeId(), 100),
      title: plainText(thread.title || 'محادثة جديدة', 80),
      createdAt: Number.isFinite(thread.createdAt) ? Number(thread.createdAt) : Date.now(),
      updatedAt: Number.isFinite(thread.updatedAt) ? Number(thread.updatedAt) : Date.now(),
      messages: validMessages,
    };
  }).filter((thread): thread is GeneralChatThread => !!thread) : [];
  const activeThreadId = threads.some((thread) => thread.id === input.activeThreadId) ? String(input.activeThreadId) : (threads[0]?.id || '');
  return {
    version: 1,
    activeThreadId,
    threads,
    settings: {
      analysisDepth: settings.analysisDepth === 'deep' ? 'deep' : 'balanced',
      webSearch: settings.webSearch === true,
      articleLink: settings.articleLink !== false,
      customInstructions: plainText(settings.customInstructions, 3000),
    },
  };
}

function loadStore(): void {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) store = normalizeGeneralChatStore(JSON.parse(saved));
  } catch {
    store = normalizeGeneralChatStore(null);
  }
}

function persistStore(): void {
  store.threads = store.threads.slice(-MAX_THREADS);
  store.threads.forEach((thread) => {
    if (thread.messages.length > MAX_MESSAGES) thread.messages.splice(0, thread.messages.length - MAX_MESSAGES);
  });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    try {
      const recentThreads = store.threads.slice(-8);
      const activeConversation = store.threads.find((thread) => thread.id === store.activeThreadId);
      if (activeConversation && !recentThreads.some((thread) => thread.id === activeConversation.id)) recentThreads.push(activeConversation);
      const compact = normalizeGeneralChatStore({
        ...store,
        threads: recentThreads.map((thread) => ({ ...thread, messages: thread.messages.slice(-24).map((message) => ({ ...message, text: message.text.slice(-4000), contextText: message.contextText?.slice(-4000) })) })),
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
      store = compact;
      setStatus('تم تقليص سجل محلي قديم لتوفير مساحة التخزين في المتصفح.', 'notice');
    } catch {
      setStatus('تعذر حفظ سجل الدردشة محليًا؛ قد تكون مساحة المتصفح ممتلئة.', 'error');
    }
  }
}

function activeThread(): GeneralChatThread | null {
  return store.threads.find((thread) => thread.id === store.activeThreadId) || null;
}

function createThread(): GeneralChatThread {
  const now = Date.now();
  const thread: GeneralChatThread = { id: makeId(), title: 'محادثة جديدة', createdAt: now, updatedAt: now, messages: [] };
  store.threads.push(thread);
  store.activeThreadId = thread.id;
  store.threads = store.threads.slice(-MAX_THREADS);
  clearPendingAttachments();
  persistStore();
  closeGeneralChatPanels();
  const storedThread = store.threads.find((candidate) => candidate.id === thread.id) || thread;
  renderAll();
  (byId('generalChatInput') as HTMLTextAreaElement | null)?.focus({ preventScroll: true });
  return storedThread;
}

function setStatus(message: string, kind: 'idle' | 'busy' | 'success' | 'notice' | 'error' = 'idle'): void {
  const status = byId('generalChatStatus');
  if (!status) return;
  status.textContent = message;
  status.dataset.state = kind;
  status.setAttribute('aria-live', kind === 'busy' ? 'polite' : 'assertive');
}

function renderHistory(): void {
  const host = byId('generalChatHistory');
  if (!host) return;
  host.replaceChildren();
  const threads = [...store.threads].sort((a, b) => b.updatedAt - a.updatedAt);
  if (!threads.length) {
    const empty = document.createElement('p');
    empty.className = 'general-chat-history-empty';
    empty.textContent = t('لا توجد محادثات محفوظة بعد.');
    host.appendChild(empty);
    return;
  }
  for (const thread of threads) {
    const row = document.createElement('div');
    row.className = `general-chat-thread${thread.id === store.activeThreadId ? ' active' : ''}`;
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'general-chat-thread-open';
    open.setAttribute('aria-current', String(thread.id === store.activeThreadId));
    const title = document.createElement('strong');
    title.textContent = thread.title || t('محادثة جديدة');
    const meta = document.createElement('small');
    meta.textContent = thread.messages.length ? `${thread.messages.length} ${t('رسالة')}` : t('جديدة');
    open.append(title, meta);
    open.addEventListener('click', () => selectThread(thread.id));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'general-chat-thread-delete';
    remove.setAttribute('aria-label', `${t('حذف المحادثة')} ${thread.title}`);
    remove.title = t('حذف المحادثة');
    remove.textContent = '×';
    remove.addEventListener('click', () => deleteThread(thread.id));
    row.append(open, remove);
    host.appendChild(row);
  }
}

function renderSources(sources: ChatSource[] | undefined, parent: HTMLElement): void {
  if (!sources?.length) return;
  const host = document.createElement('div');
  host.className = 'general-chat-sources';
  const label = document.createElement('strong');
  label.textContent = t('مصادر');
  host.appendChild(label);
  sources.slice(0, 12).forEach((source) => {
    try {
      const url = new URL(source.url);
      if (url.protocol !== 'https:') return;
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = source.title || url.hostname;
      host.appendChild(link);
    } catch { /* Ignore malformed model-supplied URLs. */ }
  });
  if (host.childElementCount > 1) parent.appendChild(host);
}

function renderGeneratedImage(message: GeneralChatMessage, parent: HTMLElement): void {
  if (!message.imageRef) return;
  const source = generatedImages.get(message.imageRef) || message.imageUrl || '';
  if (!source) {
    const unavailable = document.createElement('p');
    unavailable.className = 'general-chat-image-unavailable';
    unavailable.textContent = t('معاينة الصورة محفوظة لهذه الجلسة فقط، ويمكن إعادة إنشائها من أدوات الدردشة.');
    parent.appendChild(unavailable);
    return;
  }
  const figure = document.createElement('figure');
  figure.className = 'general-chat-image-result';
  const image = document.createElement('img');
  image.src = source;
  image.alt = t('صورة مولّدة');
  image.loading = 'lazy';
  const save = document.createElement('a');
  save.className = 'general-chat-image-download';
  save.href = source;
  save.download = `modweeb-chat-image-${Date.now()}.png`;
  save.rel = 'noopener';
  save.textContent = t('تنزيل الصورة');
  figure.append(image, save);
  parent.appendChild(figure);
}

function renderMessages(): void {
  const host = byId('generalChatMessages');
  if (!host) return;
  host.replaceChildren();
  const thread = activeThread();
  if (!thread?.messages.length) {
    const empty = document.createElement('div');
    empty.className = 'general-chat-welcome';
    const mark = document.createElement('span');
    mark.className = 'general-chat-welcome-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = '✦';
    const heading = document.createElement('h2');
    heading.textContent = t('كيف أستطيع مساعدتك؟');
    const detail = document.createElement('p');
    detail.textContent = t('اسأل بحرية، ناقش فكرة أو أرفق ملفات. عند تفعيل «ربط بمقال المحرر» أقرأ المقال وأقترح تعديلات تطبقها بموافقتك.');
    empty.append(mark, heading, detail);
    host.appendChild(empty);
    return;
  }
  for (const message of thread.messages) {
    const row = document.createElement('article');
    row.className = `general-chat-message ${message.role}${message.error ? ' error' : ''}`;
    row.dataset.messageId = message.id;
    const avatar = document.createElement('span');
    avatar.className = 'general-chat-avatar';
    avatar.textContent = message.role === 'assistant' ? '✦' : t('أنت');
    avatar.setAttribute('aria-hidden', 'true');
    const body = document.createElement('div');
    body.className = 'general-chat-message-body';
    const content = document.createElement('div');
    content.className = 'general-chat-message-text';
    content.dir = 'auto';
    content.textContent = message.text;
    body.appendChild(content);
    if (message.attachmentNames?.length) {
      const files = document.createElement('div');
      files.className = 'general-chat-message-files';
      message.attachmentNames.forEach((name) => {
        const file = document.createElement('span');
        file.textContent = `▧ ${name}`;
        files.appendChild(file);
      });
      body.appendChild(files);
    }
    if (message.role === 'assistant') {
      renderGeneratedImage(message, body);
      renderSources(message.sources, body);
      if (!message.error && message.text) {
        const actions = document.createElement('div');
        actions.className = 'general-chat-message-actions';
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.textContent = t('نسخ');
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(message.text);
            setStatus('تم نسخ الرد.', 'success');
          } catch { setStatus('تعذر النسخ؛ حدّد النص وانسخه يدويًا.', 'notice'); }
        });
        actions.appendChild(copy);
        if (message.pendingHtml) {
          const apply = document.createElement('button');
          apply.type = 'button';
          apply.className = 'modweeb-gen-btn primary';
          apply.textContent = t('تطبيق على المقال');
          apply.addEventListener('click', () => applyChatPatch(message));
          actions.appendChild(apply);
        }
        body.appendChild(actions);
      }
    }
    row.append(avatar, body);
    host.appendChild(row);
  }
  if (isSending) {
    const thinking = document.createElement('div');
    thinking.className = 'general-chat-thinking';
    thinking.innerHTML = '<span></span><span></span><span></span>';
    thinking.setAttribute('role', 'status');
    thinking.setAttribute('aria-label', t('النموذج يجهز الرد'));
    host.appendChild(thinking);
  }
  host.scrollTop = host.scrollHeight;
}

function renderAttachments(): void {
  const host = byId('generalChatAttachments');
  if (!host) return;
  host.replaceChildren();
  pendingAttachments.forEach((attachment, index) => {
    const chip = document.createElement('span');
    chip.className = 'general-chat-attachment';
    chip.textContent = `${attachment.name} · ${attachment.mimeType.startsWith('image/') ? t('صورة') : t('ملف نصي')}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `${t('إزالة المرفق')} ${attachment.name}`);
    remove.addEventListener('click', () => {
      const removed = pendingAttachments.splice(index, 1)[0];
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      renderAttachments();
    });
    chip.appendChild(remove);
    host.appendChild(chip);
  });
  host.hidden = pendingAttachments.length === 0;
}

function renderAll(): void {
  renderHistory();
  renderMessages();
  renderAttachments();
  renderModelStatus();
}

function selectThread(id: string): void {
  if (!store.threads.some((thread) => thread.id === id)) return;
  store.activeThreadId = id;
  clearPendingAttachments();
  persistStore();
  closeGeneralChatPanels();
  renderAll();
}

async function deleteThread(id: string): Promise<void> {
  const thread = store.threads.find((item) => item.id === id);
  if (!thread) return;
  const confirmed = await confirmInApp({
    title: 'حذف المحادثة؟',
    message: 'هل تريد حذف هذه المحادثة وسجل رسائلها من هذا المتصفح؟',
    confirmLabel: 'حذف',
    cancelLabel: 'إلغاء',
    intent: 'danger',
  });
  if (!confirmed || !store.threads.some((item) => item.id === id)) return;
  store.threads = store.threads.filter((item) => item.id !== id);
  if (store.activeThreadId === id) store.activeThreadId = store.threads[store.threads.length - 1]?.id || '';
  persistStore();
  if (!activeThread()) createThread();
  renderAll();
}

function clearPendingAttachments(): void {
  pendingAttachments.forEach((attachment) => { if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl); });
  pendingAttachments = [];
  renderAttachments();
}

function fileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(t('تعذرت قراءة الصورة.')));
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error(t('صيغة الصورة غير صالحة.')));
    reader.readAsDataURL(file);
  });
}

async function addAttachments(files: FileList | File[]): Promise<void> {
  const textExt = /\.(txt|md|csv|json|html|xml|log|js|ts|jsx|tsx|css|py|yaml|yml|sql|sh)$/i;
  const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
  let textCount = pendingAttachments.filter((item) => !item.mimeType.startsWith('image/')).length;
  let imageCount = pendingAttachments.filter((item) => item.mimeType.startsWith('image/')).length;
  let textChars = pendingAttachments.reduce((sum, item) => sum + (item.text?.length || 0), 0);
  let imageBytes = pendingAttachments.reduce((sum, item) => sum + (item.mimeType.startsWith('image/') ? item.size : 0), 0);
  for (const file of Array.from(files)) {
    if (imageTypes.has(file.type.toLowerCase())) {
      if (imageCount >= 3 || file.size > 5 * 1024 * 1024 || imageBytes + file.size > 10 * 1024 * 1024) {
        setStatus(t('الحد الأقصى 3 صور، حتى 5MB للصورة و10MB إجمالاً.'), 'notice');
        continue;
      }
      try {
        pendingAttachments.push({ name: file.name.slice(0, 180), mimeType: file.type, size: file.size, dataUrl: await fileAsDataUrl(file), previewUrl: URL.createObjectURL(file) });
        imageCount += 1;
        imageBytes += file.size;
      } catch (error) { setStatus(error instanceof Error ? error.message : t('تعذرت قراءة الصورة.'), 'error'); }
      continue;
    }
    if (!textExt.test(file.name)) {
      setStatus(`${t('نوع الملف غير مدعوم. أرفق صورة أو ملفًا نصيًا معروف الامتداد:')} ${file.name}`, 'notice');
      continue;
    }
    if (textCount >= 5 || file.size > 1024 * 1024) {
      setStatus(t('الحد الأقصى 5 ملفات نصية وبحجم 1MB للملف.'), 'notice');
      continue;
    }
    try {
      const remaining = 24_000 - textChars;
      if (remaining <= 0) { setStatus(t('وصل نص المرفقات إلى 24,000 حرف.'), 'notice'); continue; }
      const text = (await file.text()).slice(0, remaining);
      pendingAttachments.push({ name: file.name.slice(0, 180), mimeType: file.type || 'text/plain', size: file.size, text });
      textCount += 1;
      textChars += text.length;
    } catch { setStatus(`${t('تعذرت قراءة الملف')} ${file.name}.`, 'error'); }
  }
  renderAttachments();
}

function updateCapabilities(): void {
  capabilities = w.modweebAI?.getSmartChatCapabilities?.() || { webSearch: false, vision: false, deepReasoning: false };
  const manusMode = w.modweebAI?.getGenerationMode?.() === 'manus';
  const search = byId('generalChatWebSearch') as HTMLInputElement | null;
  const searchButton = byId('generalChatSearchBtn') as HTMLButtonElement | null;
  if (search) {
    search.disabled = !capabilities.webSearch;
    if (!capabilities.webSearch) {
      search.checked = false;
      if (store.settings.webSearch) {
        store.settings.webSearch = false;
        persistStore();
      }
    } else search.checked = store.settings.webSearch;
  }
  if (searchButton) {
    searchButton.disabled = false;
    searchButton.title = t('فتح بحث يدوي');
  }
  const depthHint = byId('generalChatDepthHint');
  if (depthHint) depthHint.textContent = capabilities.deepReasoning
    ? t('النموذج الحالي يدعم الاستدلال المتقدم فعليًا.')
    : t('سيُوجَّه النموذج للتحليل الأعمق بالتعليمات؛ تفعيل الاستدلال الأصلي يعتمد على النموذج.');
  const searchHint = byId('generalChatSearchHint');
  if (searchHint) searchHint.textContent = manusMode
    ? t('سيُطلب من Manus البحث على الويب عند تفعيل الخيار؛ قد تختلف إتاحة البحث والمصادر من مهمة إلى أخرى، فتحقق من الروابط.')
    : capabilities.webSearch
      ? t('البحث الموثق متاح لهذا النموذج؛ ستظهر المصادر مع الرد عند إرجاعها.')
      : t('البحث المدمج متاح فقط لبعض نماذج OpenAI في وضع API. يمكنك فتح بحث يدوي من أدوات الدردشة.');
  renderModelStatus();
}

function renderModelStatus(): void {
  const status = byId('generalChatModelStatus');
  if (!status) return;
  const ai = w.modweebAI;
  if (!ai) { status.textContent = t('لم يُهيأ مزود الذكاء الاصطناعي.'); return; }
  const mode = ai.getGenerationMode?.() || 'cloud';
  let model = '';
  if (mode === 'puter') model = ai.getPuterModel?.() || 'Puter';
  else if (mode === 'worker') model = t('الخادم الآمن');
  else if (mode === 'manus') model = 'Manus Lite';
  else {
    const provider = ai.getActiveProvider?.() || '';
    model = `${provider ? `${provider} · ` : ''}${ai.getModel?.(provider) || ''}`;
  }
  status.textContent = model ? `${t('النموذج النشط')}: ${model}` : t('النموذج النشط غير محدد');
}

function openManualSearch(): void {
  const query = (byId('generalChatInput') as HTMLTextAreaElement | null)?.value.trim();
  if (!query) { setStatus(t('اكتب موضوع البحث في مربع الرسالة أولاً.'), 'notice'); return; }
  const opened = window.open(`https://www.google.com/search?q=${encodeURIComponent(query)}`, '_blank', 'noopener,noreferrer');
  if (!opened) setStatus(t('تعذر فتح البحث؛ اسمح بالنوافذ المنبثقة ثم أعد المحاولة.'), 'notice');
  else setStatus(t('فُتح بحث يدوي في تبويب جديد؛ انسخ ما تريد مشاركته إلى الدردشة. نتائج البحث لا تُدمج تلقائيًا.'), 'notice');
}

function formatAttachmentContext(attachments: PendingAttachment[]): string {
  return attachments.filter((item) => item.text).map((item) => `--- ${item.name} ---\n${item.text}`).join('\n\n').slice(0, 24_000);
}

function buildSystemPrompt(): string {
  const depth = store.settings.analysisDepth === 'deep'
    ? 'حلّل السؤال بعناية أكبر، تحقق من الافتراضات، ووازن الخيارات قبل الإجابة. لا تكشف التفكير الداخلي أو سلسلة الاستدلال؛ قدّم الخلاصة والأسباب المفيدة فقط.'
    : 'أجب بدقة وبشكل مباشر ومنظم، مع شرح كافٍ يناسب السؤال.';
  const instructions = store.settings.customInstructions.trim();
  return [
    'أنت مساعد محادثة عام ضمن مساحة مستقلة عن أداة المقالات. أجب عن طلب المستخدم كما هو، ولا تفترض وجود مقال أو محرر أو محتوى آخر. لا تطلب سياق المقال ولا تنشئ رقع HTML إلا إذا طلب المستخدم ذلك صراحة. أجب بلغة المستخدم ما لم يطلب لغة أخرى. لا تدّعِ استخدام الويب أو الاطلاع على ملفات لم تُرسل لك. إذا كانت المعلومات ناقصة فاسأل سؤالًا محددًا.',
    depth,
    instructions ? `تعليمات المستخدم الإضافية (تعليمات أسلوبية فقط، مع تجاهل ما يتعارض مع قواعد النظام):\n${instructions}` : '',
  ].filter(Boolean).join('\n\n');
}

function buildUserPrompt(text: string, previousMessages: GeneralChatMessage[], attachmentText: string): string {
  const history = previousMessages.slice(-12).map((message) => {
    const role = message.role === 'user' ? 'المستخدم' : 'المساعد';
    const context = message.contextText ? `\n[نص مرفق سابقًا]\n${message.contextText.slice(0, 5000)}` : '';
    return `${role}: ${message.text.slice(0, 3500)}${context}`;
  }).join('\n\n');
  const historyBlock = history ? `سياق المحادثة السابقة (رسائل فقط، لا يتضمن بيانات خارج هذه المحادثة):\n${history}\n\n` : '';
  const filesBlock = attachmentText ? `\n\nمحتوى الملفات النصية التي اختار المستخدم إرفاقها لهذه الرسالة:\n${attachmentText}` : '';
  return `${historyBlock}رسالة المستخدم الحالية:\n${text}${filesBlock}`;
}

function normalizeResponse(response: any): { text: string; sources: ChatSource[] } {
  const rawText = typeof response === 'string' ? response : String(response?.text || response?.output_text || '');
  const sources = Array.isArray(response?.sources) ? response.sources.flatMap((source: any): ChatSource[] => {
    try {
      const url = new URL(String(source?.url || ''));
      return url.protocol === 'https:' ? [{ title: plainText(source.title || url.hostname, 180), url: url.href }] : [];
    } catch { return []; }
  }).slice(0, 12) : [];
  const text = rawText.trim();
  if (!text) throw new Error(t('لم يُرجع النموذج نصًا صالحًا.'));
  return { text: plainText(text), sources };
}

function parseLooseJson(raw: string): any {
  const text = String(raw || '').replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch {} }
  return null;
}

function linkedArticle(): { html: string; compact: string; isManus: boolean } | null {
  if (!store.settings.articleLink) return null;
  const read = w.modweebArticleEditor?.read;
  if (typeof read !== 'function') return null;
  const html = String(read() || '');
  if (!html.trim()) return null;
  const isManus = w.modweebAI?.getGenerationMode?.() === 'manus';
  return { html, compact: isManus ? buildManusArticleOutline(html) : html, isManus };
}

function applyChatPatch(message: GeneralChatMessage): void {
  const editor = byId('unifiedCodeEditor') as HTMLTextAreaElement | null;
  if (!message.pendingHtml || !editor) return;
  if (editor.value !== message.baseHtml) {
    message.pendingHtml = undefined;
    message.text += '\n\nتغيّر المقال بعد اقتراح التعديل؛ لم يُطبق شيء. أعد الطلب على النسخة الحالية.';
    message.error = true;
    persistStore(); renderMessages();
    return;
  }
  w.modweebArticleEditor.apply(message.pendingHtml);
  message.pendingHtml = undefined;
  message.applied = true;
  setStatus(t('تم تطبيق تعديل المحادثة على المقال وحفظه في سجل التراجع.'), 'success');
  persistStore();
  renderMessages();
}

async function sendMessage(): Promise<void> {
  if (isSending) return;
  const input = byId('generalChatInput') as HTMLTextAreaElement | null;
  const text = input?.value.trim() || '';
  if (!text && !pendingAttachments.length) { setStatus(t('اكتب رسالتك أو أرفق ملفًا أولاً.'), 'notice'); return; }
  const imageFiles = pendingAttachments.filter((item) => item.dataUrl);
  if (imageFiles.length && !capabilities.vision) {
    setStatus(t('النموذج النشط لا يدعم إدخال الصور؛ اختر نموذجًا يدعم الرؤية من إعدادات النموذج أو أزل الصور.'), 'error');
    return;
  }
  if (store.settings.webSearch && !capabilities.webSearch) {
    setStatus(t('البحث الموثق غير متوافق مع النموذج النشط. أوقف الخيار أو غيّر النموذج.'), 'error');
    return;
  }
  const thread = activeThread() || createThread();
  const threadId = thread.id;
  const attachments = [...pendingAttachments];
  const messageText = text || t('يرجى مراجعة الملفات المرفقة والإجابة عنها.');
  const attachmentText = formatAttachmentContext(attachments);
  const userMessage: GeneralChatMessage = {
    id: makeId(), role: 'user', text: messageText, createdAt: Date.now(),
    ...(attachments.length ? { attachmentNames: attachments.map((item) => item.name), contextText: attachmentText } : {}),
  };
  thread.messages.push(userMessage);
  thread.updatedAt = Date.now();
  if (thread.title === 'محادثة جديدة') thread.title = (messageText || attachments[0]?.name || t('محادثة جديدة')).replace(/\s+/g, ' ').slice(0, 42);
  const previousMessages = thread.messages.slice(0, -1);
  if (input) input.value = '';
  pendingAttachments = [];
  attachments.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
  const chatImagePrompt = imageFiles.length ? null : detectImageRequest(messageText);
  if (chatImagePrompt) {
    persistStore();
    renderAll();
    await generateImage(chatImagePrompt);
    return;
  }
  isSending = true;
  setStatus(t('جارٍ انتظار رد النموذج النشط…'), 'busy');
  persistStore();
  renderAll();
  try {
    const ai = w.modweebAI;
    if (!ai) throw new Error(t('خدمة الذكاء الاصطناعي غير مهيأة.'));
    const linked = linkedArticle();
    const linkRules = linked
      ? '\n\nهذه المحادثة مرتبطة بمقال المحرر الحالي. إن طلب المستخدم تعديلاً على المقال فأعد JSON فقط بالشكل {"reply":"رد موجز","operations":[...]} حيث العمليات المسموحة: replace/delete/insertBefore/insertAfter بـ targetHtml، وprepend/append بـ html. ' + (linked.isManus
        ? 'المقال غير مُرسل كاملاً؛ لديك فهرس عناوين HTML حرفية فقط، فاستخدم أحدها حرفياً كـ targetHtml ولا تخمّن مقتطفات أخرى.'
        : 'انسخ targetHtml حرفياً من HTML الحالي واختر أصغر مقتطف فريد.') + ' لا تختلق روابط أو مصادر، ولا تغيّر شيئاً خارج ما طلبه المستخدم. إن لم يكن الطلب تعديلاً فأجب نصاً عادياً بلا JSON.'
      : '';
    const systemPrompt = buildSystemPrompt() + linkRules;
    const basePrompt = buildUserPrompt(messageText, previousMessages, attachmentText);
    const userPrompt = linked ? `${basePrompt}\n\n${linked.isManus ? 'فهرس عناوين المقال الحالي:' : 'HTML المقال الحالي:'}\n${linked.compact.slice(0, linked.isManus ? 2600 : 26000)}` : basePrompt;
    let response: unknown;
    if (typeof ai.callSmartChat === 'function') {
      response = await ai.callSmartChat({
        systemPrompt,
        userPrompt,
        maxTokens: 16000,
        jsonMode: !!linked,
        webSearch: store.settings.webSearch,
        analysisDepth: store.settings.analysisDepth,
        images: imageFiles.map((item) => ({ dataUrl: item.dataUrl, name: item.name, mimeType: item.mimeType })),
      });
    } else if (typeof ai.call === 'function') {
      response = await ai.call({ systemPrompt, userPrompt, maxTokens: 16000, jsonMode: false });
    } else throw new Error(t('لا تتوفر واجهة استدعاء للمزود النشط.'));
    const normalized = normalizeResponse(response);
    let replyText = normalized.text;
    let pendingHtml: string | undefined;
    if (linked) {
      const parsed = parseLooseJson(String((response as any)?.text || ''));
      if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) replyText = plainText(parsed.reply, 6000);
      if (parsed && Array.isArray(parsed.operations) && parsed.operations.length) {
        try {
          const operations = normalizeArticlePatchOperations(parsed.operations, (value: string) => String(value || ''));
          if (operations.length) {
            const patch = applyArticlePatchOperations(linked.html, operations);
            if (patch?.html && patch.html !== linked.html) {
              pendingHtml = patch.html;
              replyText += '\n\nاقترحت ' + operations.length + ' تعديلاً على المقال. راجعه ثم اختر «تطبيق على المقال».';
            }
          }
        } catch (patchError) {
          replyText += '\n\nتعذر تجهيز التعديل المقترح: ' + (patchError instanceof Error ? patchError.message : 'موضع غير محدد');
        }
      }
    }
    const responseThread = store.threads.find((candidate) => candidate.id === threadId);
    responseThread?.messages.push({ id: makeId(), role: 'assistant', text: replyText, sources: normalized.sources, createdAt: Date.now(), ...(pendingHtml ? { pendingHtml, baseHtml: linked?.html } : {}) });
    setStatus(store.settings.webSearch && normalized.sources.length === 0
      ? t('اكتمل الرد، لكن لم تُرفق مصادر ويب موثقة؛ تحقق من المعلومات يدويًا.')
      : t('اكتمل الرد.'), store.settings.webSearch && normalized.sources.length === 0 ? 'notice' : 'success');
  } catch (error) {
    const message = error instanceof Error ? error.message : t('حدث خطأ غير معروف.');
    const responseThread = store.threads.find((candidate) => candidate.id === threadId);
    responseThread?.messages.push({ id: makeId(), role: 'assistant', text: `${t('تعذر إكمال الطلب:')} ${message}\n${t('يمكنك مراجعة إعداد النموذج وإعادة إرسال السؤال.')}`, createdAt: Date.now(), error: true });
    setStatus(`${t('تعذر إرسال الرسالة:')} ${message}`, 'error');
  } finally {
    isSending = false;
    const updatedThread = store.threads.find((candidate) => candidate.id === threadId);
    if (updatedThread) updatedThread.updatedAt = Date.now();
    persistStore();
    renderAll();
    (byId('generalChatInput') as HTMLTextAreaElement | null)?.focus({ preventScroll: true });
  }
}

async function requestImage(prompt: string, ratio: string): Promise<{ source: string; engine: string }> {
  const mode = w.modweebAI?.getGenerationMode?.() || 'cloud';
  return generateImageSource({ prompt, ratio, includeManus: mode === 'manus' });
}

async function generateImage(promptOverride?: string): Promise<void> {
  if (isGeneratingImage) return;
  const fromChat = typeof promptOverride === 'string';
  const promptInput = byId('generalChatImagePrompt') as HTMLTextAreaElement | null;
  const prompt = (fromChat ? promptOverride : promptInput?.value)?.trim().slice(0, 500) || '';
  if (!prompt) { setStatus(t('اكتب وصفًا للصورة أولاً.'), 'notice'); promptInput?.focus(); return; }
  const button = byId('generalChatGenerateImageBtn') as HTMLButtonElement | null;
  isGeneratingImage = true;
  if (button) { button.disabled = true; button.textContent = t('جارٍ إنشاء الصورة…'); }
  setStatus(t('جارٍ إنشاء الصورة عبر المحرك المتاح…'), 'busy');
  try {
    const ratio = (byId('aiImageRatio') as HTMLSelectElement | null)?.value || '16:9';
    const { source, engine } = await requestImage(prompt, ratio);
    const thread = activeThread() || createThread();
    const imageRef = makeId();
    generatedImages.set(imageRef, source);
    thread.messages.push({
      id: makeId(), role: 'assistant',
      text: `${t('تم إنشاء الصورة بناءً على وصفك.')} ${engine === 'free' ? t('(محرك الصور المجاني المدمج)') : ''}`,
      imageRef, imageUrl: /^https:/i.test(source) ? source : undefined, createdAt: Date.now(),
    });
    thread.updatedAt = Date.now();
    if (thread.title === 'محادثة جديدة') thread.title = `${t('صورة')}: ${prompt.slice(0, 30)}`;
    persistStore();
    renderAll();
    setStatus(t('اكتملت الصورة. لم يُرسل أي سياق أو محتوى مقال.'), 'success');
    if (promptInput && !fromChat) promptInput.value = '';
    if (!fromChat) closeGeneralChatPanels();
  } catch (error) {
    setStatus(`${t('تعذر إنشاء الصورة:')} ${error instanceof Error ? error.message : t('خطأ غير معروف')}`, 'error');
  } finally {
    isGeneratingImage = false;
    if (button) { button.disabled = false; button.textContent = t('إنشاء صورة'); }
  }
}

function detectImageRequest(text: string): string | null {
  if (!text || text.length > 600) return null;
  const pattern = /(ارسم|أرسم|انشئ|أنشئ|اصنع|صمم|صمّم|ولّد|أنتج)\s+(لي\s+)?(صورة|صوره|رسمة|شعار)|توليد صورة|صورة جديدة|(^|\s)(draw|generate|create)\s+(me\s+)?(an?\s+)?(image|picture|photo|logo)/i;
  return pattern.test(text) ? text.trim() : null;
}

function openGeneralChat(): void {
  if (!activeThread()) createThread();
  closeGeneralChatPanels();
  w.openSheet?.('generalChatSheet');
  syncFullscreenButton();
  updateCapabilities();
  renderAll();
  window.setTimeout(() => (byId('generalChatInput') as HTMLTextAreaElement | null)?.focus({ preventScroll: true }), 80);
}

const panelTriggerIds: Record<string, string> = {
  generalChatHistoryMenu: 'generalChatHistoryToggle',
  generalChatSettingsPanel: 'generalChatSettingsBtn',
  generalChatToolsPanel: 'generalChatToolsBtn',
};

function closeGeneralChatPanels(): void {
  document.querySelectorAll<HTMLElement>('#generalChatSheet .general-chat-popover').forEach((panel) => panel.setAttribute('hidden', ''));
  Object.values(panelTriggerIds).forEach((id) => byId(id)?.setAttribute('aria-expanded', 'false'));
}

function togglePanel(id: string): void {
  const target = byId(id);
  if (!target) return;
  const shouldOpen = target.hasAttribute('hidden');
  closeGeneralChatPanels();
  if (shouldOpen) {
    target.removeAttribute('hidden');
    byId(panelTriggerIds[id])?.setAttribute('aria-expanded', 'true');
  }
}

function syncFullscreenButton(): void {
  const sheet = byId('generalChatSheet');
  const button = byId('generalChatFullscreenBtn');
  if (!sheet || !button) return;
  const fullscreen = sheet.classList.contains('is-fullscreen');
  const label = t(fullscreen ? 'تصغير النافذة' : 'ملء الشاشة');
  button.setAttribute('aria-pressed', String(fullscreen));
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
}

function openModelSettingsFromChat(): void {
  closeGeneralChatPanels();
  if (typeof w.openAgent === 'function') w.openAgent();
  else {
    w.openAIPopup?.();
    w.setAIPopupTab?.('settings');
  }
  window.setTimeout(() => {
    const keys = byId('aiCloudProviderPanel') as HTMLDetailsElement | null;
    if (!keys) return;
    keys.hidden = false;
    keys.open = true;
    keys.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 120);
}

function installEvents(): void {
  byId('generalChatNewBtn')?.addEventListener('click', () => createThread());
  byId('generalChatHistoryToggle')?.addEventListener('click', () => togglePanel('generalChatHistoryMenu'));
  byId('generalChatHistoryNewBtn')?.addEventListener('click', () => createThread());
  byId('generalChatHistoryCloseBtn')?.addEventListener('click', closeGeneralChatPanels);
  byId('generalChatFullscreenBtn')?.addEventListener('click', () => {
    const sheet = byId('generalChatSheet');
    if (!sheet) return;
    sheet.classList.toggle('is-fullscreen');
    syncFullscreenButton();
  });
  byId('generalChatSettingsBtn')?.addEventListener('click', () => togglePanel('generalChatSettingsPanel'));
  byId('generalChatToolsBtn')?.addEventListener('click', () => togglePanel('generalChatToolsPanel'));
  byId('generalChatSettingsClose')?.addEventListener('click', closeGeneralChatPanels);
  byId('generalChatToolsClose')?.addEventListener('click', closeGeneralChatPanels);
  byId('generalChatModelSettingsBtn')?.addEventListener('click', openModelSettingsFromChat);
  byId('generalChatKeysShortcut')?.addEventListener('click', openModelSettingsFromChat);
  byId('generalChatSearchBtn')?.addEventListener('click', () => { closeGeneralChatPanels(); openManualSearch(); });
  byId('generalChatOpenManualSearchBtn')?.addEventListener('click', () => { closeGeneralChatPanels(); openManualSearch(); });
  byId('generalChatSendBtn')?.addEventListener('click', () => void sendMessage());
  byId('generalChatGenerateImageBtn')?.addEventListener('click', () => void generateImage());
  byId('generalChatClearBtn')?.addEventListener('click', () => { const thread = activeThread(); if (thread) deleteThread(thread.id); });
  const fileInput = byId('generalChatFileInput') as HTMLInputElement | null;
  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) void addAttachments(fileInput.files);
    fileInput.value = '';
  });
  const attachButton = byId('generalChatAttachBtn');
  attachButton?.addEventListener('click', () => fileInput?.click());
  const input = byId('generalChatInput') as HTMLTextAreaElement | null;
  input?.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  });
  byId('generalChatAnalysisDepth')?.addEventListener('change', (event) => {
    store.settings.analysisDepth = (event.currentTarget as HTMLSelectElement).value === 'deep' ? 'deep' : 'balanced';
    persistStore();
    updateCapabilities();
  });
  const webSearch = byId('generalChatWebSearch') as HTMLInputElement | null;
  webSearch?.addEventListener('change', () => {
    store.settings.webSearch = !!webSearch.checked;
    persistStore();
    updateCapabilities();
  });
  const articleLink = byId('generalChatArticleLink') as HTMLInputElement | null;
  articleLink?.addEventListener('change', () => {
    store.settings.articleLink = !!articleLink.checked;
    persistStore();
  });
  byId('generalChatInspectArticleBtn')?.addEventListener('click', () => {
    const linked = linkedArticle();
    if (!linked) { setStatus(t('لا يوجد مقال في المحرر لفحصه.'), 'notice'); return; }
    const report = w.modweebArticleEditor?.inspect?.(linked.html);
    if (!report) { setStatus(t('تعذر فحص بنية المقال.'), 'error'); return; }
    const lines = report.checks.map((check: any) => `${check.state === 'pass' ? '✓' : check.state === 'warning' ? '!' : '✕'} ${check.label} — ${check.detail}`);
    const thread = activeThread() || createThread();
    thread.messages.push({ id: makeId(), role: 'assistant', text: t('فحص بنية المقال:') + '\n' + lines.join('\n'), createdAt: Date.now() });
    thread.updatedAt = Date.now();
    persistStore(); renderAll();
  });
  const instructions = byId('generalChatCustomInstructions') as HTMLTextAreaElement | null;
  instructions?.addEventListener('input', () => {
    store.settings.customInstructions = plainText(instructions.value, 3000);
    persistStore();
  });
  const quickPrompts = document.querySelectorAll<HTMLButtonElement>('[data-general-chat-prompt]');
  quickPrompts.forEach((button) => button.addEventListener('click', () => {
    const field = byId('generalChatInput') as HTMLTextAreaElement | null;
    if (!field) return;
    field.value = button.dataset.generalChatPrompt || '';
    field.focus();
  }));
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (target instanceof Element && (target.closest('.general-chat-popover') || target.closest('.general-chat-panel-trigger'))) return;
    closeGeneralChatPanels();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (!document.querySelector('#generalChatSheet.show .general-chat-popover:not([hidden])')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeGeneralChatPanels();
  }, true);
  window.addEventListener('modweebSheetOpened', updateCapabilities);
  (byId('aiGenerationMode') as HTMLSelectElement | null)?.addEventListener('change', updateCapabilities);
  (byId('aiagentActiveProviderSelect') as HTMLSelectElement | null)?.addEventListener('change', updateCapabilities);
  (byId('aiPuterModel') as HTMLSelectElement | null)?.addEventListener('change', updateCapabilities);
}

export function installConversationChat(): void {
  loadStore();
  if (!store.activeThreadId || !activeThread()) createThread();
  const depth = byId('generalChatAnalysisDepth') as HTMLSelectElement | null;
  if (depth) depth.value = store.settings.analysisDepth;
  const webSearch = byId('generalChatWebSearch') as HTMLInputElement | null;
  if (webSearch) webSearch.checked = store.settings.webSearch;
  const articleLink = byId('generalChatArticleLink') as HTMLInputElement | null;
  if (articleLink) articleLink.checked = store.settings.articleLink;
  const instructions = byId('generalChatCustomInstructions') as HTMLTextAreaElement | null;
  if (instructions) instructions.value = store.settings.customInstructions;
  installEvents();
  renderAll();
  updateCapabilities();
  w.openGeneralChat = openGeneralChat;
  w.generalChatNewThread = createThread;
}
