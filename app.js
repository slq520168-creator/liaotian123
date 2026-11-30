/**
 * 角色聊天：角色独立历史、真实模型回复与可取消的请求生命周期。
 */
const CHAT_API_URL = (() => {
  try {
    const url = new URL(window.LIAOTIAN_CONFIG?.chatApiUrl || '', location.href);
    if (!window.LIAOTIAN_CONFIG?.chatApiUrl || url.username || url.password) return '';
    if (url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.href;
  } catch (error) {}
  return '';
})();
const CHAT_LIMITS = Object.freeze({message: 30000, personality: 12000, system: 24000, reply: 30000, history: 12000});
const DEFAULT_AVATAR = 'assets/avatars/nuannuan-portrait.jpg';
const DEFAULT_USER_AVATAR = 'assets/avatars/user.svg';
const MAX_AVATAR_DATA_LENGTH = 180000;
const REQUEST_TIMEOUT_MS = 50000;
const LONG_REQUEST_TIMEOUT_MS = 50000;
const SITE_VERSION = '20261117-create3d53';
const UPDATE_COMPOSER_KEY = 'liaotian_update_composer';
let lastSiteVersionCheck = 0;
let checkingSiteVersion = false;
let characters = [];
let activeCharacterId = 'nuannuan';
let chatHistories = Object.create(null);
let selectedFormAvatar = DEFAULT_AVATAR;
let editingCharacterId = '';
let userAvatar = DEFAULT_USER_AVATAR;
let roleAvatarUploadVersion = 0;
let userAvatarUploadVersion = 0;
let roleAvatarBusy = false;
let playerProfile = {id: '', name: '', about: ''};
let roleMemories = Object.create(null);
const previousVisits = Object.create(null);
const ROLE_SCENES=Object.freeze({default:'延续当前剧情',cafe:'安静咖啡馆的桌边',night:'城市夜晚的霓虹街头',seaside:'海边日落，浪声轻轻',home:'熟悉而温馨的客厅',fantasy:'奇幻冒险旅途'});
const roleScenes=Object.create(null);
try{const saved=JSON.parse(localStorage.getItem('liaotian_role_scenes_v1')||'{}');if(saved&&typeof saved==='object')for(const [id,scene] of Object.entries(saved))if(Object.hasOwn(ROLE_SCENES,scene))roleScenes[id]=scene;}catch{}
function currentRoleScene(id){return Object.hasOwn(ROLE_SCENES,roleScenes[id])?roleScenes[id]:'default';}
function setRoleScene(id,scene){if(!characters.some(char=>char.id===id)||!Object.hasOwn(ROLE_SCENES,scene))return false;roleScenes[id]=scene;try{localStorage.setItem('liaotian_role_scenes_v1',JSON.stringify(roleScenes));}catch{}return true;}
function regenerateCurrentReply(){
  const char=characters.find(char=>char.id===activeCharacterId);
  if(!char||pendingReplies.has(char.id)||(replyErrors.get(char.id)?.retryAt||0)>Date.now())return false;
  const history=chatHistories[char.id]||[],last=history.findLastIndex(msg=>msg.sender==='user');
  if(last<0)return false;
  history.splice(last+1);replyErrors.delete(char.id);saveDataToStorage();requestCharacterReply(char);return true;
}
window.RoleChatActions=Object.freeze({
 scene:id=>currentRoleScene(id||activeCharacterId),
 setScene:(scene,id)=>setRoleScene(id||activeCharacterId,scene),
 regenerate:regenerateCurrentReply,
 activeCharacter:()=>characters.find(char=>char.id===activeCharacterId)||null,
 history:()=>[...(chatHistories[activeCharacterId]||[])]
});
let replyLength = 'auto';
let chatStyle = 'mature';
let lastConnectionWarmAt = 0;
const pendingReplies = new Map();
const replyErrors = new Map();
const byId = id => document.getElementById(id);
const sidebar = byId('sidebar');
const sidebarOverlay = byId('sidebarOverlay');
const presetCharacterList = byId('presetCharacterList');
const customCharacterList = byId('customCharacterList');
const headerAvatar = byId('headerAvatar');
const headerName = byId('headerName');
const headerTag = byId('headerTag');
const messagesContainer = byId('messagesContainer');
const messagesDiv = byId('messages');
const quickRepliesDiv = byId('quickReplies');
const userInput = byId('userInput');
const sendBtn = byId('sendBtn');
const createModalOverlay = byId('createModalOverlay');
const dialogReturnFocus = new Map();
let sidebarReturnFocus = null;
const createRoleForm = byId('createRoleForm');
const presetAvatarPicker = byId('presetAvatarPicker');
const roleAvatarUpload = byId('roleAvatarUpload');
const userAvatarUpload = byId('userAvatarUpload');
const replyStatus = byId('replyStatus');

function readStoredJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    console.warn('无法读取本机记录：', key);
    return fallback;
  }
}

function safeAvatar(value, fallback = DEFAULT_AVATAR) {
  if (typeof value !== 'string') return fallback;
  const src = value.trim();
  if (src.length <= MAX_AVATAR_DATA_LENGTH && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) return src;
  // Trusted built-in narrative cover SVGs only; never accept arbitrary user-provided SVG data URIs.
  if (src.length <= MAX_AVATAR_DATA_LENGTH && src.startsWith('data:image/svg+xml;charset=utf-8,') && typeof PRESET_CHARACTERS!=='undefined' && PRESET_CHARACTERS.some(char=>char.isPreset&&char.avatarIsStoryPoster&&char.avatar===src)) return src;
  if (/^assets\/(?:avatars\/[a-z0-9_-]+\.(?:svg|jpg|jpeg|png|webp)|role-portraits\/(?:(?:stories|originals)\/)?[a-z0-9_-]+\.(?:webp|jpg|jpeg|png))$/i.test(src)) return src;
  try {
    const url = new URL(src);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch (error) {}
  return fallback;
}

function normalizeCustomCharacter(value) {
  if (!value || typeof value !== 'object' || !/^custom_[a-z0-9_-]+$/i.test(value.id || '')) return null;
  if (!['name', 'tag', 'greeting', 'personality'].every(key => typeof value[key] === 'string' && value[key].trim())) return null;
  // Keep the saved recipe until the 3D catalog loads and sanitizes it. Rebuilding
  // it from prose loses settings that have their own structured fields.
  let visualRecipe=null;
  try {
    if(value.visualRecipe&&typeof value.visualRecipe==='object'&&!Array.isArray(value.visualRecipe)){
      const serialized=JSON.stringify(value.visualRecipe);
      if(serialized.length<=16000)visualRecipe=JSON.parse(serialized);
    }
  } catch {}
  const imported = value.roleSource === 'code';
  const field = (key, limit) => {
    const text = typeof value[key] === 'string' ? value[key].trim() : '';
    return imported ? text : text.slice(0, limit);
  };
  const cardFields = {};
  if (imported) {
    for (const key of ['description','mes_example','system_prompt','post_history_instructions']) {
      if (typeof value[key] === 'string' && value[key].trim()) cardFields[key] = value[key].trim();
    }
    for (const key of ['tags','alternate_greetings']) {
      if (Array.isArray(value[key])) cardFields[key] = value[key].filter(text => typeof text === 'string' && text.trim());
    }
  }
  return {
    id: value.id, isPreset: false,
    ...(value.roleKind==='2d'?{roleKind:'2d'}:{}),
    ...(value.animeOriginal===true?{animeOriginal:true,category:'动漫'}:{}),
    ...(value.roleSource==='code'?{roleSource:'code'}:{}),
    ...(typeof value.templateOrigin==='string'&&/^[a-z0-9_-]{1,80}$/i.test(value.templateOrigin)?{templateOrigin:value.templateOrigin}:{}),
    ...(visualRecipe?{visualRecipe}:{}),
    ...cardFields,
    name: field('name', 12), tag: field('tag', 20),
    greeting: field('greeting', 300), personality: field('personality', CHAT_LIMITS.personality),
    avatar: safeAvatar(value.avatar),
    // Preserve only known same-template local portraits; a replacement avatar starts a new gallery.
    portraitGallery: (()=>{const template=value.templateOrigin&&typeof PRESET_CHARACTERS!=='undefined'&&Array.isArray(PRESET_CHARACTERS)?PRESET_CHARACTERS.find(c=>c.id===value.templateOrigin):null;const allowed=template?rolePortraitCatalog(template,{localOnly:true}):[];return allowed.includes(value.avatar)?[value.avatar,...allowed.filter(src=>src!==value.avatar)]:[];})(),
    video: typeof value.video === 'string' && /^https:\/\/[^\s]{1,900}$/i.test(value.video.trim()) ? value.video.trim() : '',
    gender: ['male', 'female', 'unspecified'].includes(value.gender) ? value.gender : 'unspecified',
    age: Number.isFinite(Number(value.age)) && Number(value.age) >= 18 ? Math.min(100, Math.floor(Number(value.age))) : 24,
    voice: field('voice', 240) || '忠实使用用户设定的性格和说话风格，保持自然、尊重和体贴。',
    interests: field('interests', 240) || '',
    relationship: field('relationship', 300) || '',
    background: field('background', 600) || '',
    conversation: value.conversation && typeof value.conversation === 'object' && !Array.isArray(value.conversation) ? Object.fromEntries(Object.entries(value.conversation).filter(([key, text]) => key.length < 20 && typeof text === 'string').slice(0, 8).map(([key, text]) => [key, text.slice(0, 300)])) : null,
    quickReplies: Array.isArray(value.quickReplies) && value.quickReplies.some(x => typeof x === 'string' && x.trim()) ? value.quickReplies.filter(x => typeof x === 'string' && x.trim()).slice(0, 12).map(x => x.slice(0, 100)) : ['你好，认识一下', '今天想找你聊聊', '说说你喜欢的事', '听听我的心事', '我有件开心的事', '讲一个有意思的小故事']
  };
}

function loadDataFromStorage() {
  const profile = readStoredJSON('liaotian_player_profile', {});
  playerProfile = {id: typeof profile?.id === 'string' ? profile.id.slice(0, 80) : makeId(), name: typeof profile?.name === 'string' ? profile.name.slice(0, 24) : '', about: typeof profile?.about === 'string' ? profile.about.slice(0, 600) : ''};
  const memories = readStoredJSON('liaotian_role_memories', {});
  // Preserve inactive-role memory entries while the active gallery is 2D-only.
  roleMemories=memories&&typeof memories==='object'&&!Array.isArray(memories)?Object.assign(Object.create(null),memories):Object.create(null);
  const length = readStoredJSON('liaotian_reply_length', 'auto');
  replyLength = ['auto', 'short', 'long'].includes(length) ? length : 'auto';
  const style = readStoredJSON('liaotian_chat_style', 'mature');
  chatStyle = typeof style === 'string' && Object.hasOwn(ROLE_CHAT_STYLES, style) ? style : 'mature';
  try {
    const storedAvatar = localStorage.getItem('liaotian_user_avatar');
    if (storedAvatar) userAvatar = safeAvatar(storedAvatar, DEFAULT_USER_AVATAR);
  } catch (error) {}
  const storedCustoms=readStoredJSON('liaotian_custom_chars',[]);
  const previousCustoms=Array.isArray(storedCustoms)?storedCustoms:[];
  const isRetired3D=char=>Boolean(char&&typeof char==='object'&&
    (char.roleKind==='3d'||char.roleKind!=='2d'&&char.roleSource!=='code'&&typeof char.personality==='string'&&char.personality.includes('【角色自定义设定】')));
  const retiredCustoms=previousCustoms.filter(isRetired3D);
  if(retiredCustoms.length)try{
    const saved=readStoredJSON('liaotian_archived_3d_custom_v1',[]);
    const byId=new Map((Array.isArray(saved)?saved:[]).filter(x=>x?.id).map(x=>[x.id,x]));
    for(const char of retiredCustoms)if(char.id)byId.set(char.id,char);
    localStorage.setItem('liaotian_archived_3d_custom_v1',JSON.stringify([...byId.values()]));
  }catch{}
  const seen = new Set(PRESET_CHARACTERS.map(char => char.id));
  const customs=previousCustoms.filter(char=>!isRetired3D(char)).map(normalizeCustomCharacter).filter(char => {
    if (!char || seen.has(char.id)) return false;
    seen.add(char.id);
    return true;
  });
  characters = PRESET_CHARACTERS.concat(customs);
  const storedHistories = readStoredJSON('liaotian_chat_histories', {});
  // Keep retired 3D conversation data without exposing obsolete character cards.
  chatHistories=storedHistories&&typeof storedHistories==='object'&&!Array.isArray(storedHistories)?Object.assign(Object.create(null),storedHistories):Object.create(null);
  if (storedHistories && typeof storedHistories === 'object' && !Array.isArray(storedHistories)) {
    characters.forEach(char => {
      const history = storedHistories[char.id];
      if (!Array.isArray(history)) return;
      chatHistories[char.id] = history.filter(msg => msg && ['user', 'bot'].includes(msg.sender) && typeof msg.text === 'string').map(msg => ({
        id: typeof msg.id === 'string' ? msg.id : makeId(),
        sender: msg.sender, text: msg.text,
        ...(validPortraitMessage(msg,char)?{kind:'portrait',imagePath:msg.imagePath}:{}),
        createdAt: typeof msg.createdAt === 'string' ? msg.createdAt.slice(0, 30) : '',
        timestamp: typeof msg.timestamp === 'string' ? msg.timestamp.slice(0, 20) : ''
      }));
      if (chatHistories[char.id].filter(m=>!validPortraitMessage(m,char)).at(-1)?.sender === 'user') {
        const unanswered=chatHistories[char.id].filter(m=>!validPortraitMessage(m,char)).at(-1);
        window.RoleStory?.recoverUnanswered?.(char.id,unanswered.text);
        replyErrors.set(char.id, {message: '回复未完成，请重试。'});
      }
    });
  }
  characters.forEach(char => {
    roleMemories[char.id] = ROLE_MEMORY.normalize(memories?.[char.id]);
    if (!Object.hasOwn(memories || {}, char.id)) {
      (chatHistories[char.id] || []).filter(msg => msg.sender === 'user').forEach(msg => ROLE_MEMORY.learn(roleMemories[char.id], msg.text, msg.createdAt || ''));
    }
    previousVisits[char.id] = roleMemories[char.id].lastSeen;
  });
  let lastActive = '';
  try { lastActive = localStorage.getItem('liaotian_active_char') || ''; } catch (error) {}
  activeCharacterId = characters.some(char => char.id === lastActive) ? lastActive : PRESET_CHARACTERS[0].id;
}

function saveDataToStorage() {
  try {
    localStorage.setItem('liaotian_custom_chars', JSON.stringify(characters.filter(char => !char.isPreset)));
    localStorage.setItem('liaotian_chat_histories', JSON.stringify(chatHistories));
    localStorage.setItem('liaotian_active_char', activeCharacterId);
    localStorage.setItem('liaotian_player_profile', JSON.stringify(playerProfile));
    localStorage.setItem('liaotian_role_memories', JSON.stringify(roleMemories));
    localStorage.setItem('liaotian_reply_length', JSON.stringify(replyLength));
    localStorage.setItem('liaotian_chat_style', JSON.stringify(chatStyle));
    if (replyStatus.textContent.startsWith('设备存储空间不足') || replyStatus.textContent.startsWith('本机保存失败')) replyStatus.textContent = '';
    return true;
  } catch (error) {
    // Never delete older conversations to make a failed write look successful.
    // The user can export an existing backup without losing a single stored message.
    const quota = error && (error.name === 'QuotaExceededError' || error.code === 22 || error.code === 1014);
    replyStatus.textContent = quota
      ? '设备存储空间不足，原聊天记录没有清理；请先导出备份。'
      : '本机保存失败，已有记录保持不变，请稍后重试。';
    return false;
  }
}

function makeId() {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function getCurrentTime() {
  const now = new Date();
  return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
}

function createAvatar(src, className, name) {
  const img = document.createElement('img');
  img.className = className;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = name + '的头像';
  img.src = safeAvatar(src);
  img.onerror = () => {
    img.onerror = null;
    img.src = DEFAULT_AVATAR;
  };
  return img;
}

function updateViewportHeight() {
  const viewport = window.visualViewport;
  const height = viewport ? viewport.height : window.innerHeight;
  document.documentElement.style.setProperty('--app-height', Math.round(height) + 'px');
  document.documentElement.style.setProperty('--viewport-top', viewport ? Math.max(0, viewport.offsetTop) + 'px' : '0px');
  const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  document.documentElement.classList.toggle('keyboard-open', typing && height < window.innerHeight - 100);
  syncSidebarLayout();
}

function usesSidebarDrawer() {
  return window.matchMedia('(max-width: 767px)').matches ||
    (document.documentElement.classList.contains('keyboard-open') && window.matchMedia('(max-width: 1199px)').matches);
}

function syncSidebarLayout() {
  const drawer = usesSidebarDrawer();
  if (!drawer) {
    sidebar.classList.remove('active');
    sidebarOverlay.classList.remove('active');
    byId('openSidebarBtn').setAttribute('aria-expanded', 'false');
  }
  const drawerOpen = drawer && sidebar.classList.contains('active');
  sidebar.setAttribute('aria-hidden', String(drawer && !drawerOpen));
  sidebar.inert = drawer && !drawerOpen;
  document.querySelector('.chat-main').inert = drawerOpen;
}

function restoreInterfaceFocus(previous) {
  const bounds = previous?.getBoundingClientRect();
  const visible = bounds && bounds.width && bounds.height && bounds.right > 0 && bounds.x < window.innerWidth && bounds.bottom > 0 &&
    bounds.y < window.innerHeight && !previous.closest('[inert]');
  (visible && previous.isConnected ? previous : byId('roleDetailsBtn')).focus({preventScroll: true});
}

function renderChatStyleControl() {
  let group = byId('chatStyleControls');
  if (!group) {
    group = document.createElement('div');
    group.id = 'chatStyleControls';
    group.className = 'chat-tool-group';
    document.querySelector('.chat-tools').insertBefore(group, byId('emojiBtn').nextSibling);
  }
  group.replaceChildren();
  const label = document.createElement('label');
  label.htmlFor = 'chatStyle';
  label.textContent = '风格';
  const select = document.createElement('select');
  select.id = 'chatStyle';
  select.setAttribute('aria-label', '聊天风格');
  Object.entries(ROLE_CHAT_STYLES).forEach(([value, style]) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = style.label;
    select.appendChild(option);
  });
  group.append(label, select);
}

function init() {
  window.RoleCatalogPolicy?.install?.();
  renderChatStyleControl();
  loadDataFromStorage();
  setupEventListeners();
  updateUserAvatarPreview();
  byId('replyLength').value = replyLength;
  byId('chatStyle').value = chatStyle;
  // The initial screen is the role lobby; do not construct hidden chat history, sidebar or rewrite all saved conversations.
  if(!byId('roleDiscovery')){renderEmojiPicker();switchCharacter(activeCharacterId,false);}
  restoreUpdateComposer();
  updateViewportHeight();
  warmReplyConnection();
  checkSiteVersion();
  document.addEventListener('visibilitychange', () => {if (!document.hidden) {warmReplyConnection(); checkSiteVersion();}});
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  window.addEventListener('resize', updateViewportHeight);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateViewportHeight);
    window.visualViewport.addEventListener('scroll', updateViewportHeight);
  }
  document.addEventListener('focusin', () => {requestAnimationFrame(updateViewportHeight); setTimeout(updateViewportHeight, 350);});
  document.addEventListener('focusout', () => {requestAnimationFrame(updateViewportHeight); setTimeout(updateViewportHeight, 350);});
}

function restoreUpdateComposer() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(UPDATE_COMPOSER_KEY) || 'null');
    if (draft?.charId === activeCharacterId && typeof draft.text === 'string') {
      userInput.value = draft.text.slice(0, CHAT_LIMITS.message);
      updateComposer();
      sessionStorage.removeItem(UPDATE_COMPOSER_KEY);
    }
  } catch (error) {}
}

async function checkSiteVersion() {
  if (navigator.onLine === false || checkingSiteVersion || Date.now() - lastSiteVersionCheck < 30000) return;
  checkingSiteVersion = true;
  lastSiteVersionCheck = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('version.json?check=' + Date.now(), {cache: 'no-store', credentials: 'omit', signal: controller.signal});
    if (!response.ok) return;
    const {version} = await response.json();
    if (typeof version !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(version) || version === SITE_VERSION || byId('siteUpdateNotice')) return;
    const notice = document.createElement('div');
    notice.id = 'siteUpdateNotice'; notice.className = 'site-update'; notice.setAttribute('role', 'status');
    const label = document.createElement('span'); label.textContent = '有新版可用';
    const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-outline'; button.textContent = '更新页面';
    button.addEventListener('click', () => {
      if (pendingReplies.size) {label.textContent = '等当前回复结束后再更新'; return;}
      try {
        sessionStorage.setItem(UPDATE_COMPOSER_KEY, JSON.stringify({charId: activeCharacterId, text: userInput.value}));
        if (byId('roleCodeModalOverlay').classList.contains('active')) {
          sessionStorage.setItem(ROLE_CODE_DRAFT_KEY, byId('roleCodeEditor').value);
          sessionStorage.setItem(ROLE_CODE_TARGET_KEY, roleCodeEditingId);
        }
      } catch (error) {label.textContent = '草稿无法保存，请先复制输入内容'; return;}
      const url = new URL(location.href); url.searchParams.set('v', version);
      location.replace(url.href);
    });
    notice.append(label, button);
    document.querySelector('.chat-main').prepend(notice);
  } catch (error) {
    // An unavailable update check must never block chatting or role editing.
  } finally {clearTimeout(timer); checkingSiteVersion = false;}
}

function warmReplyConnection() {
  if (!CHAT_API_URL || window.LIAOTIAN_CONFIG?.chatApiKind === 'studio-free' || navigator.onLine === false || Date.now() - lastConnectionWarmAt < 300000) return;
  lastConnectionWarmAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  // 只预热连接和函数，不生成回复，也不发送用户资料。
  fetch(CHAT_API_URL, {method: 'GET', credentials: 'omit', cache: 'no-store', signal: controller.signal}).catch(() => {}).finally(() => clearTimeout(timer));
}

function setupEventListeners() {
  byId('openSidebarBtn').addEventListener('click', openSidebar);
  byId('closeSidebarBtn').addEventListener('click', closeSidebar);
  sidebarOverlay.addEventListener('click', closeSidebar);
  byId('switchCharBtn').addEventListener('click', openSidebar);
  byId('clearChatBtn').addEventListener('click', clearCurrentChat);
  userInput.addEventListener('input', () => {
    userInput.style.height = 'auto';
    userInput.style.height = Math.min(userInput.scrollHeight, 120) + 'px';
    updateComposer();
  });
  userInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      handleSendMessage();
    }
  });
  sendBtn.addEventListener('click', handleSendMessage);
  byId('roleImageMessageBtn')?.addEventListener('click',()=>{const char=characters.find(item=>item.id===activeCharacterId);if(char)window.RoleDiscovery?.openPortrait?.(char.id);});
  byId('openCreateModalBtn').addEventListener('click', () => {
    closeSidebar();
    openModal();
  });
  byId('closeModalBtn').addEventListener('click', closeModal);
  byId('cancelModalBtn').addEventListener('click', closeModal);
  createModalOverlay.addEventListener('click', event => {
    if (event.target === createModalOverlay) closeModal();
  });
  document.addEventListener('keydown', event => {
    const dialog = document.querySelector('.modal-overlay.active');
    if (event.key === 'Escape') {
      if (dialog) {
        if (dialog.id === 'createModalOverlay') closeModal();
        else closeDialog(dialog.id);
      } else if (sidebar.classList.contains('active')) closeSidebar();
      else {
        byId('emojiPicker').hidden = true;
        byId('emojiBtn').setAttribute('aria-expanded', 'false');
      }
      event.preventDefault();
    } else if (event.key === 'Tab') {
      const container = dialog || (usesSidebarDrawer() && sidebar.classList.contains('active') ? sidebar : null);
      if (container) {
        const controls = [...container.querySelectorAll('button, a[href], input, select, textarea, [tabindex="0"]')]
          .filter(item => !item.disabled && !item.hidden && item.getClientRects().length);
        const first = controls[0], last = controls[controls.length - 1];
        if (first && (!container.contains(document.activeElement) || document.activeElement === container.querySelector('.modal') ||
          (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last))) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    }
  });
  byId('chooseRoleAvatarBtn').addEventListener('click', () => roleAvatarUpload.click());
  roleAvatarUpload.addEventListener('change', handleRoleAvatarUpload);
  byId('changeUserAvatarBtn').addEventListener('click', () => userAvatarUpload.click());
  userAvatarUpload.addEventListener('change', handleUserAvatarUpload);
  createRoleForm.addEventListener('submit', handleCreateRole);
  byId('chooseRoleCodeFileBtn').addEventListener('click', () => byId('roleCodeUpload').click());
  byId('useRoleCodeTemplateBtn').addEventListener('click', useRoleCodeTemplate);
  byId('roleCodeEditor').addEventListener('input', saveRoleCodeDraft);
  byId('closeRoleCodeBtn').addEventListener('click', () => closeDialog('roleCodeModalOverlay'));
  byId('cancelRoleCodeBtn').addEventListener('click', () => closeDialog('roleCodeModalOverlay'));
  byId('roleCodeForm').addEventListener('submit', handleRoleCodeSubmit);
  byId('roleCodeEditor').addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      byId('roleCodeForm').requestSubmit();
    }
  });
  byId('roleCodeUpload').addEventListener('change', handleRoleCodeUpload);
  byId('replyLength').addEventListener('change', () => {replyLength = byId('replyLength').value; saveDataToStorage();});
  byId('chatStyle').addEventListener('change', () => {
    const value = byId('chatStyle').value;
    if (!Object.hasOwn(ROLE_CHAT_STYLES, value)) return;
    chatStyle = value;
    const char = characters.find(item => item.id === activeCharacterId);
    renderQuickReplies(char);
    updateComposer();
    saveDataToStorage();
  });
  byId('emojiBtn').addEventListener('click', () => {
    byId('emojiPicker').hidden = !byId('emojiPicker').hidden;
    byId('emojiBtn').setAttribute('aria-expanded', String(!byId('emojiPicker').hidden));
  });
  byId('openMemoryBtn').addEventListener('click', openMemoryModal);
  byId('closeMemoryBtn').addEventListener('click', () => closeDialog('memoryModalOverlay'));
  byId('savePlayerProfileBtn').addEventListener('click', savePlayerProfile);
  byId('saveRolePreferencesBtn').addEventListener('click', saveRolePreferences);
  byId('forgetRoleMemoryBtn').addEventListener('click', forgetRoleMemory);
  byId('saveBackupBtn').addEventListener('click', saveBackup);
  byId('restoreBackupBtn').addEventListener('click', () => byId('backupUpload').click());
  byId('backupUpload').addEventListener('change', restoreBackup);
  byId('roleDetailsBtn').addEventListener('click', openRoleDetails);
  byId('closeRoleDetailsBtn').addEventListener('click', () => closeDialog('roleDetailsOverlay'));
  byId('adjustRoleBtn').addEventListener('click', () => {closeDialog('roleDetailsOverlay'); openMemoryModal();});
  ['memoryModalOverlay', 'roleDetailsOverlay', 'roleCodeModalOverlay'].forEach(id => byId(id).addEventListener('click', event => {if (event.target === byId(id)) closeDialog(id);}));
  window.addEventListener('online', () => {
    replyErrors.forEach((failure, id) => {
      const char = characters.find(item => item.id === id);
      if (failure.offline && char) requestCharacterReply(char);
    });
  });
  window.addEventListener('pagehide', () => {
    pendingReplies.forEach(job => job.controller.abort());
  });
}

function openSidebar() {
  renderSidebar();
  if (!usesSidebarDrawer()) {
    sidebar.querySelector('.character-card.active')?.scrollIntoView({block: 'nearest'});
    return;
  }
  sidebarReturnFocus = document.activeElement;
  sidebar.classList.add('active');
  sidebarOverlay.classList.add('active');
  byId('openSidebarBtn').setAttribute('aria-expanded', 'true');
  syncSidebarLayout();
  byId('closeSidebarBtn').focus({preventScroll: true});
}

function closeSidebar() {
  const wasOpen = sidebar.classList.contains('active');
  sidebar.classList.remove('active');
  sidebarOverlay.classList.remove('active');
  byId('openSidebarBtn').setAttribute('aria-expanded', 'false');
  syncSidebarLayout();
  if (wasOpen) restoreInterfaceFocus(sidebarReturnFocus);
  sidebarReturnFocus = null;
}

let sidebarCatalogKey = '';
function renderSidebar() {
  const key=JSON.stringify(characters.map(char=>[char.id,char.name,char.tag,char.avatar,char.isPreset]));
  if(key===sidebarCatalogKey){
    sidebar.querySelectorAll('.character-card').forEach(card=>{const active=card.dataset.characterId===activeCharacterId;card.classList.toggle('active',active);card.querySelector('.character-choice')?.setAttribute('aria-pressed',String(active));});
    return;
  }
  sidebarCatalogKey=key;
  presetCharacterList.replaceChildren();
  customCharacterList.replaceChildren();
  byId('presetRoleTitle').textContent = '角色';
  characters.forEach(char => {
    const card = document.createElement('div');
    card.className = 'character-card' + (char.id === activeCharacterId ? ' active' : '');
    card.dataset.characterId = char.id;
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.className = 'character-choice';
    choose.setAttribute('aria-label', '与' + char.name + '聊天');
    choose.setAttribute('aria-pressed', String(char.id === activeCharacterId));
    choose.appendChild(createAvatar(char.avatar, 'avatar', char.name));
    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = char.name;
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = char.tag;
    info.append(name, tag);
    choose.appendChild(info);
    choose.addEventListener('click', () => {
      switchCharacter(char.id);
      closeSidebar();
    });
    card.appendChild(choose);
    if (!char.isPreset) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'edit-role-btn';
      edit.textContent = '编辑';
      edit.setAttribute('aria-label', '编辑' + char.name);
      edit.addEventListener('click', () => {closeSidebar(); openModal(char.id);});
      card.appendChild(edit);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'delete-btn';
      remove.textContent = '×';
      remove.setAttribute('aria-label', '删除' + char.name);
      remove.addEventListener('click', () => deleteCustomCharacter(char.id));
      card.appendChild(remove);
    }
    (char.isPreset ? presetCharacterList : customCharacterList).appendChild(card);
  });
}

function switchCharacter(charId, save = true) {
  window.RoleHome?.close?.();
  const char = characters.find(item => item.id === charId);
  if (!char) return;
  activeCharacterId = charId;
  headerName.textContent = char.name;
  headerTag.textContent = char.tag;
  headerAvatar.onerror = () => {
    headerAvatar.onerror = null;
    headerAvatar.src = DEFAULT_AVATAR;
  };
  headerAvatar.src = safeAvatar(char.avatar);
  headerAvatar.alt = char.name + '的头像';
  let createdHistory=false;
  if (!chatHistories[charId] || chatHistories[charId].length === 0) {
    createdHistory=true;
    chatHistories[charId] = [{id: makeId(), sender: 'bot', text: expandRoleCardText(char.greeting,char), timestamp: getCurrentTime(), createdAt: new Date().toISOString()}];
  }
  if (!roleMemories[charId]) roleMemories[charId] = ROLE_MEMORY.normalize(null);
  if(!document.body.classList.contains('role-discovery-open')){
    if(!byId('emojiPicker')?.childElementCount)renderEmojiPicker();
    renderMessages();renderQuickReplies(char);
    if(sidebarCatalogKey||!usesSidebarDrawer())renderSidebar();
    updateComposer();
  }
  if(save){if(createdHistory)saveDataToStorage();else try{localStorage.setItem('liaotian_active_char',charId)}catch{}}
}

function cancelReply(charId) {
  const job = pendingReplies.get(charId);
  if (job) job.controller.abort();
  pendingReplies.delete(charId);
  replyErrors.delete(charId);
}

function deleteCustomCharacter(charId) {
  const char = characters.find(item => item.id === charId && !item.isPreset);
  if (!char || !confirm('确定删除“' + char.name + '”及其聊天记录吗？')) return;
  cancelReply(charId);
  characters = characters.filter(item => item.id !== charId);
  delete chatHistories[charId];
  delete roleMemories[charId];
  switchCharacter(activeCharacterId === charId ? PRESET_CHARACTERS[0].id : activeCharacterId);
}

function formatCharacterReply(text) {
  return text.replace(/\r\n?/g, '\n').split('\n').filter(line => line.trim()).join('\n').trim();
}

function portraitSources(char){
  if(!char?.isPreset&&!char?.templateOrigin)return [];
  return rolePortraitCatalog(char,{localOnly:true});
}
function validPortraitMessage(msg,char){
  return msg?.kind==='portrait'&&msg.sender==='bot'&&portraitSources(char).includes(msg.imagePath);
}
function addPortraitMessage(char,requestedPath=null){
  const history=chatHistories[char.id],gallery=portraitSources(char);
  if(!Array.isArray(history)||!gallery.length)return false;
  const last=history.filter(m=>validPortraitMessage(m,char)).at(-1)?.imagePath;
  const src=gallery.includes(requestedPath)?requestedPath:gallery[(gallery.indexOf(last)+1)%gallery.length];
  history.push({id:makeId(),sender:'bot',kind:'portrait',imagePath:src,text:'角色相册',timestamp:getCurrentTime(),createdAt:new Date().toISOString()});
  saveDataToStorage();
  return true;
}
function sendPortraitMessage(requestedPath=null){
  const char=characters.find(item=>item.id===activeCharacterId);
  if(!char||!addPortraitMessage(char,requestedPath))return false;
  renderMessages();updateComposer();return true;
}
function appendMessageToDOM(msg, char, target=messagesDiv) {
  const row = document.createElement('div');
  row.className = 'message-row ' + msg.sender;
  row.dataset.messageId = msg.id || '';
  if (msg.sender === 'bot') {
    row.appendChild(createAvatar(char.avatar, 'message-avatar avatar', char.name));
  } else {
    const avatarButton = document.createElement('button');
    avatarButton.type = 'button';
    avatarButton.className = 'message-avatar-button';
    avatarButton.setAttribute('aria-label', '从相册设置我的头像');
    avatarButton.appendChild(createAvatar(userAvatar, 'message-avatar avatar', '我'));
    avatarButton.addEventListener('click', () => userAvatarUpload.click());
    row.appendChild(avatarButton);
  }
  const content = document.createElement('div');
  content.className = 'message-content';
  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  if(validPortraitMessage(msg,char)){
    bubble.classList.add('role-image-bubble');
    const open=document.createElement('button');
    open.type='button';open.className='role-message-image-open';open.setAttribute('aria-label','放大'+char.name+'的相册图片');
    const img=document.createElement('img');img.loading='lazy';img.decoding='async';img.alt=char.name+'的相册图片';img.src=msg.imagePath;
    img.addEventListener('error',()=>{open.hidden=true;caption.textContent='相册图片暂不可用';},{once:true});
    open.append(img);open.addEventListener('click',()=>window.RoleDiscovery?.openPortrait?.(char.id,msg.imagePath));
    const caption=document.createElement('span');caption.className='role-image-caption';caption.textContent='角色相册';
    const save=document.createElement('a');save.href=msg.imagePath;save.download=msg.imagePath.split('/').pop();save.textContent='保存';save.setAttribute('aria-label','保存角色图片');caption.append(' · ',save);
    bubble.append(open,caption);
  }else bubble.textContent = msg.sender === 'bot' ? formatCharacterReply(msg.text) : msg.text;
  const time = document.createElement('span');
  time.className = 'message-time';
  time.textContent = msg.timestamp || '';
  content.append(bubble, time);
  if(msg.sender==='bot'&&msg.id&&!msg.id.startsWith('stream_')&&!validPortraitMessage(msg,char)&&window.RoleVoiceStage){const read=document.createElement('button');read.type='button';read.className='role-reply-read';read.textContent='朗读';read.setAttribute('aria-label','朗读这条回复');read.addEventListener('click',()=>window.RoleVoiceStage.read(msg.text,char));content.appendChild(read);}
  row.appendChild(content);
  target.appendChild(row);return row;
}

let messageRenderRole='',messageRenderRows=new Map();
function renderMessages() {
  if(document.body.classList.contains('role-discovery-open'))return;
  const char = characters.find(item => item.id === activeCharacterId);
  if (!char) return;
  const job = pendingReplies.get(char.id),identity=JSON.stringify([char.id,char.avatar,userAvatar]);
  if(messageRenderRole!==identity){messageRenderRole=identity;messageRenderRows.clear();messagesDiv.replaceChildren();}
  const next=new Map(),ordered=[];const staging=document.createDocumentFragment();
  for(const msg of chatHistories[char.id]||[]){
    if(job?.revealing&&msg.id===job.finalMessageId)continue;
    const key=String(msg.id||''),stamp=JSON.stringify([msg.sender,msg.text,msg.timestamp,msg.kind,msg.imagePath]),old=messageRenderRows.get(key);
    const row=key&&old?.stamp===stamp?old.row:appendMessageToDOM(msg,char,staging);
    if(key)next.set(key,{stamp,row});ordered.push(row);
  }
  const keep=new Set(ordered);for(const row of [...messagesDiv.children])if(!keep.has(row))row.remove();
  let cursor=messagesDiv.firstElementChild;for(const row of ordered){if(row!==cursor)messagesDiv.insertBefore(row,cursor);cursor=row.nextElementSibling;}
  messageRenderRows=next;
  if (job?.text) appendMessageToDOM({id: job.finalMessageId || 'stream_' + char.id, sender: 'bot', text: job.text}, char);
  else if (job) renderTypingIndicator(char);
  const failure = replyErrors.get(char.id);
  if (failure) {
    if (failure.partial) appendMessageToDOM({sender: 'bot', text: failure.partial}, char);
    const errorRow = document.createElement('div');
    errorRow.className = 'reply-error';
    errorRow.setAttribute('role', 'alert');
    const text = document.createElement('span');
    text.textContent = (failure.retryAt||0)>Date.now() ? failure.message : failure.message.replace(/请\s*\d+\s*秒后重试。/,'可以重试。');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-outline btn-sm';
    retry.textContent = '重试';
    retry.addEventListener('click', () => {if((failure.retryAt||0)>Date.now()){text.textContent='服务暂忙，请 '+Math.ceil((failure.retryAt-Date.now())/1000)+' 秒后重试。';return;}requestCharacterReply(char);});
    errorRow.append(text, retry);
    messagesDiv.appendChild(errorRow);
  }
  scrollToBottom();
}

function renderTypingIndicator(char) {
  const row = document.createElement('div');
  row.className = 'message-row bot typing-row';
  row.setAttribute('role', 'status');
  row.setAttribute('aria-label', char.name + '正在回复');
  row.appendChild(createAvatar(char.avatar, 'message-avatar avatar', char.name));
  const bubble = document.createElement('div');
  bubble.className = 'message-bubble typing-indicator';
  for (let index = 0; index < 3; index++) {
    const dot = document.createElement('span');
    dot.className = 'typing-dot';
    bubble.appendChild(dot);
  }
  row.appendChild(bubble);
  messagesDiv.appendChild(row);
}

function renderQuickReplies(char) {
  quickRepliesDiv.replaceChildren();
  const starters = ROLE_CHAT_STYLES[chatStyle].starters;
  const replies = starters.length ? [...starters, ...(char.quickReplies || []).slice(0, 4)] : char.quickReplies || [];
  [...new Set(replies)].forEach(text => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'quick-chip';
    chip.textContent = text;
    chip.addEventListener('click', () => {
      if (pendingReplies.has(activeCharacterId)) return;
      userInput.value = text;
      handleSendMessage();
    });
    quickRepliesDiv.appendChild(chip);
  });
}

function updateComposer() {
  const busy = pendingReplies.has(activeCharacterId);
  sendBtn.disabled = busy || !userInput.value.trim();
  const imageBtn=byId('roleImageMessageBtn'),char=characters.find(item=>item.id===activeCharacterId);if(imageBtn){imageBtn.hidden=!portraitSources(char).length;imageBtn.disabled=false;}
  sendBtn.setAttribute('aria-label', busy ? '等待角色回复' : '发送消息');
  quickRepliesDiv.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  if(!replyStatus.textContent.startsWith('设备存储空间不足')&&!replyStatus.textContent.startsWith('本机保存失败'))replyStatus.textContent = '';
  userInput.placeholder = '给' + headerName.textContent + '发送消息…';
}

function handleSendMessage() {
  const text = userInput.value.trim();
  const char = characters.find(item => item.id === activeCharacterId);
  if (!text || !char || pendingReplies.has(char.id)) return;
  const retryAt=replyErrors.get(char.id)?.retryAt||0;
  if(retryAt>Date.now()){replyStatus.textContent='服务暂忙，请 '+Math.ceil((retryAt-Date.now())/1000)+' 秒后重试，输入内容已保留。';return;}
  if (text.length > CHAT_LIMITS.message) {
    replyStatus.textContent = '每条消息最多30000字，请分段发送。';
    return;
  }
  if (!CHAT_API_URL) {
    replyStatus.textContent = '聊天接口未配置，请联系站点维护者。';
    return;
  }
  const createdAt = new Date().toISOString();
  if(!Array.isArray(chatHistories[char.id]))chatHistories[char.id]=[];
  chatHistories[char.id].push({id: makeId(), sender: 'user', text: text, timestamp: getCurrentTime(), createdAt});
  try { roleMemories[char.id]=ROLE_MEMORY.normalize(roleMemories[char.id]); ROLE_MEMORY.learn(roleMemories[char.id], text, createdAt); } catch { /* A memory failure cannot prevent sending the user's message. */ }
  const named = text.match(/(?:我叫|我的名字是|叫我)[“「"']?([^，。！？、\s”」"']{1,24})/);
  if (named && !/^(?:如果|假如|假设)/.test(text)) {
    const name = named[1].split(/今年|今天|最近|已经|正在|喜欢|来自/)[0];
    if (name && name.length <= 12) playerProfile.name = name;
  }
  userInput.value = '';
  userInput.style.height = 'auto';
  replyErrors.delete(char.id);
  saveDataToStorage();
  return requestCharacterReply(char);
}

function replyProfile(latest, preference, storyActive = false) {
  const requested = /(?:讲|写|继续|接着|编|展开).{0,8}(?:故事|剧情|长文|小说)|(?:详细|长一点|多写|完整解释|展开说)|·\s*第\d+章选择】/.test(latest);
  const simple = /^(?:你好|嗨|哈喽|在吗|早安|晚安|嗯|哦|好|哈哈|谢谢|想你)[呀啊呢哦哈！!。？?~～\s]*$/u.test(latest.trim()) || /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\s]+$/u.test(latest.trim());
  const extended = requested || (!simple && (preference === 'long' || storyActive));
  return {extended,maxTokens:extended?4096:180};
}
function expandRoleCardText(text,char){
  if(char.roleSource!=='code')return text;
  return String(text).replace(/\{\{\s*(char|user)\s*\}\}/gi,(_,key)=>key.toLowerCase()==='char'?char.name:playerProfile.name||'你');
}
function buildSystemPrompt(char) {
  const gender = char.gender === 'male' ? '成年男性' : char.gender === 'female' ? '成年女性' : '成年角色';
  const scenes = char.conversation && typeof char.conversation === 'object' ?
    Object.entries(char.conversation).filter(([, value]) => typeof value === 'string').map(([key, value]) => key + '：' + value).join('\n') : ROLE_REPLY_SCENES.join('\n');
  const settings = [
    ['角色描述',char.description !== char.personality ? char.description : ''],
    ['性格',char.personality], ['说话风格',char.voice], ['兴趣',char.interests],
    ['角色背景（虚构设定）',char.background], ['相处方式',char.relationship],
    ['示例对话',char.mes_example], ['角色专属设定',char.system_prompt]
  ].filter(([,value])=>value).map(([label,value])=>label+'：'+expandRoleCardText(value,char)).join('\n');
  const base = ROLE_CHAT_RULES.join('\n') + '\n当前角色：' + char.name + '，' + char.age + '岁，' + gender +
    '。\n' + settings +
    '\n当前虚构场景：' + ROLE_SCENES[currentRoleScene(char.id)] + '。继续原先剧情、关系和事实，不重新开始。' +
    '\n不同情境的接话方式（用来理解性格，不是固定回复，不要照着念）：\n' + expandRoleCardText(scenes,char) +
    '\n本轮顺着对方正在聊的事接话。变化措辞和节奏，直接输出角色说的话，不复述这些规则。';
  const latest = (chatHistories[char.id] || []).filter(msg => msg.sender === 'user').at(-1)?.text || '';
  const memory = ROLE_MEMORY.prompt(roleMemories[char.id] || ROLE_MEMORY.normalize(null), playerProfile, latest, previousVisits[char.id]);
  const plotRule=window.RoleStory?.contextFor?.(char.id)||'';
  const profile = replyProfile(latest, replyLength, Boolean(plotRule && typeof document !== 'undefined' && document.getElementById('roleStoryPanel')?.hidden === false));
  const lengthRule = profile.extended
    ? '仅在用户要求长文或正在推进故事时，按需要展开，保持完整。'
    : '本轮是普通聊天：像手机私聊，默认一句，最多两句短口语，通常8到35个中文字，最多约60字。简单问候只接一句。不要展开剧情、动作旁白、环境描写、解释、总结或无关追问。最多一个贴切表情，也可以不用。不要复述用户的消息。';
  const lastBot = (chatHistories[char.id] || []).filter(msg => msg.sender === 'bot'&&!validPortraitMessage(msg,char)).at(-1)?.text || '';
  const preferences = roleMemories[char.id]?.preferences.join(' ') || '';
  const noQuestion = /(?:不要|别|少|不用).{0,16}(?:追问|反问|问号|问题)/.test(preferences) || /[？?]\s*$/.test(lastBot) && !/[？?]\s*$/.test(latest);
  const styleRule = '\n当前聊天风格：' + ROLE_CHAT_STYLES[chatStyle].label + '。\n' + ROLE_CHAT_STYLES[chatStyle].rules.join('\n');
  const isCard=char.roleSource==='code';
  const context = isCard ? '你正在扮演虚构的成年角色'+char.name+'，'+char.age+'岁。用角色自己的身份和语气直接回应玩家，延续已有对话和记忆。' : base + (plotRule?'\n'+plotRule:'') + styleRule + '\n' + lengthRule +
    '\n回复排版紧凑，必要时换行。' + (noQuestion?'本轮直接接话，不追加追问。':'');
  const ending = (isCard ? '\n'+settings : '\n表情可选：🤭、👀、😌。按性格和情绪偶尔使用一个。\n最终本轮输出要求：' + lengthRule) +
    (char.post_history_instructions?'\n剧情连续性设定：'+expandRoleCardText(char.post_history_instructions,char):'');
  const room = CHAT_LIMITS.system - context.length - ending.length;
  if (room < 0) throw new Error('角色设定展开后超出聊天接口容量，请缩短人设、背景或示例后保存。');
  return context + memory.slice(0,Math.min(4000,room)) + ending;

}

function buildRequestMessages(char) {
  const stored=(chatHistories[char.id]||[]).filter(m=>!validPortraitMessage(m,char));
  const lastUser=stored.findLastIndex(msg=>msg.sender==='user');
  const history=lastUser<0?[]:stored.slice(Math.max(0,lastUser-19),lastUser+1);
  const latestUser=history.length-1;
  const recent = [];
  let budget = CHAT_LIMITS.history;
  for (let i = history.length - 1; i >= 0; i--) {
    const full = i === latestUser;
    const content = history[i].text.slice(0, full ? CHAT_LIMITS.message : Math.max(0,Math.min(1600, budget)));
    if (!content) continue;
    if (!full) budget -= content.length;
    recent.unshift({role: history[i].sender === 'user' ? 'user' : 'assistant', content});
  }
  return [{role: 'system', content: buildSystemPrompt(char)}, ...recent];
}

// Pace the presentation of an already received reply, never invent model text.
function replyGraphemes(text) {
  return typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(text), item => item.segment)
    : Array.from(text);
}
async function revealCharacterReply(char, job, text) {
  if (typeof document === 'undefined' || document.hidden || activeCharacterId !== char.id ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
  const units = replyGraphemes(text);
  const step = Math.max(1, Math.ceil(units.length / 120));
  const started = Date.now();
  let visible = '', offset = 0;
  while (offset < units.length && pendingReplies.get(char.id) === job &&
         !job.controller.signal.aborted && activeCharacterId === char.id && !document.hidden) {
    if (Date.now() - started >= 9000) break;
    const take = Math.min(step, units.length - offset);
    const chunk = units.slice(offset, offset + take).join('');
    visible += chunk;
    offset += take;
    job.text = visible;
    const bubble = messagesDiv.querySelector('[data-message-id="' + job.finalMessageId + '"] .message-bubble');
    if (bubble) {
      const pinned = messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < 96;
      bubble.textContent = visible;
      if (pinned) scrollToBottom();
    } else renderMessages();
    if (offset >= units.length) break;
    const punctuation = /[。！？!?…\n]$/u.test(chunk) ? 105 : /[，、,；;：:]$/u.test(chunk) ? 55 : 0;
    const delay = (units.length > 180 ? 16 : 22 + Math.random() * 16) + punctuation;
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}

async function requestCharacterReply(char) {
  if (pendingReplies.has(char.id) || !characters.some(item => item.id === char.id)) return;
  const cooldown=replyErrors.get(char.id)?.retryAt||0;
  if(cooldown>Date.now()){if(activeCharacterId===char.id)renderMessages();return;}
  const controller = new AbortController();
  const latest = (chatHistories[char.id] || []).filter(msg => msg.sender === 'user').at(-1)?.text || '';
  const profile = replyProfile(latest, replyLength, Boolean(window.RoleStory?.has?.(char.id) && typeof document !== 'undefined' && document.getElementById('roleStoryPanel')?.hidden === false));
  const longRequest = profile.extended;
  const job = {controller, timedOut: false, text: '', messages: [], maxTokens: profile.maxTokens};
  pendingReplies.set(char.id, job);
  replyErrors.delete(char.id);
  // The network lifecycle must not depend on optional presentation or voice controls.
  const refresh=()=>{
    if(activeCharacterId!==char.id)return;
    try{renderMessages();}catch{if(typeof replyStatus!=='undefined'&&replyStatus)replyStatus.textContent='消息显示暂时异常，聊天请求仍可继续。';}
    try{updateComposer();}catch{}
  };
  refresh();
  const timer = setTimeout(() => {
    job.timedOut = true;
    controller.abort();
  }, window.LIAOTIAN_CONFIG?.chatApiKind === 'studio-free' ? 120000 : longRequest ? LONG_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  try {
    let text = '';
    const startedAt=Date.now();
    job.messages = buildRequestMessages(char);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (navigator.onLine === false) throw new TypeError('offline');
        const response = await fetch(CHAT_API_URL, {
          method: 'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({messages:job.messages,max_tokens:job.maxTokens}),
          signal: controller.signal, credentials: 'omit', cache: 'no-store'
        });
        if (!response.ok) {
          const serverRetryAfter=Number(response.headers.get('retry-after')); const retryAfter=Number.isFinite(serverRetryAfter)&&serverRetryAfter>0?Math.ceil(serverRetryAfter):null;
          const error = new Error(response.status === 429 ? (retryAfter && retryAfter<86400 ? '请求较多，请 ' + retryAfter + ' 秒后重试。' : '模型额度暂不可用，消息已保留。') : response.status === 402 ? '免费服务额度暂不可用，请稍后重试；不会调用收费接口。' : response.status === 401 ? '服务鉴权失败，请刷新页面后重试。' : response.status === 403 ? '免费服务暂时拒绝请求，请稍后重试。' : response.status === 400 ? '消息格式异常，请重新发送。' : response.status === 413 ? '消息较长，请分段发送。' : response.status === 422 ? '这条消息暂时无法继续，请调整表达。' : response.status === 503 ? '模型暂时没连上，消息已保留。' : '连接失败，请重试。');
          if([429,503].includes(response.status)&&retryAfter&&response.headers.get('x-role-chat-limiter')!=='upstream')error.retryAt=Date.now()+retryAfter*1000;
          // The same-origin Worker already tried its eligible providers. Never immediately replay that entire chain.
          error.retryable = !retryAfter && [408, 500, 502, 503, 504].includes(response.status);
          // One bounded recovery for a transient Worker outage only, never for quota/auth errors.
          if(response.status===503&&retryAfter&&retryAfter<=8)error.recoveryDelay=retryAfter*1000;
          throw error;
        }
        text = await readModelReply(response, delta => {
          if (pendingReplies.get(char.id) !== job) return;
          job.text = (job.text + delta).slice(0, CHAT_LIMITS.reply);
          if (activeCharacterId !== char.id) return;
          try{const bubble = messagesDiv.querySelector('[data-message-id="stream_' + char.id + '"] .message-bubble');
          if (bubble) {bubble.textContent = formatCharacterReply(job.text); scrollToBottom();}
          else renderMessages();}catch{/* Display is not part of stream validation. */}
        });
        break;
      } catch (error) {
        const elapsed=Date.now()-startedAt;
        const recoveryDelay=Number(error.recoveryDelay)||0;
        if (attempt || job.text || controller.signal.aborted || navigator.onLine === false || elapsed>8000 || !(recoveryDelay || error.retryable || error instanceof TypeError)) throw error;
        await new Promise(resolve => setTimeout(resolve, recoveryDelay||250));
        if(controller.signal.aborted||pendingReplies.get(char.id)!==job)throw error;
      }
    }
    if (!text.trim()) throw new Error('没有收到回复，请重试。');
    if (pendingReplies.get(char.id) !== job || !chatHistories[char.id]) return;
    clearTimeout(timer); // Network timeout must not interrupt a completed reply's display.
    const reply = {id: makeId(), sender: 'bot', text: formatCharacterReply(char.roleSource==='code' ? expandRoleCardText(text,char) : text).slice(0, CHAT_LIMITS.reply), timestamp: getCurrentTime(), createdAt: new Date().toISOString()};
    const buffered = !job.text;
    if (buffered) {job.revealing = true; job.finalMessageId = reply.id;}
    chatHistories[char.id].push(reply);
    previousVisits[char.id] = '';
    saveDataToStorage();
    // The actual model reply is committed before optional scene, animation or speech work.
    try{const advanced=window.RoleStory?.commitPending?.(char.id,latest,text);if(advanced&&activeCharacterId===char.id)window.RoleDiscovery?.refreshScene?.();}catch{}
    if (buffered) {try{await revealCharacterReply(char, job, reply.text);}catch{/* Finally renders the full saved reply. */}}
  } catch (error) {
    if (pendingReplies.get(char.id) !== job) return;
    if (error.name === 'AbortError' && !job.timedOut) return;
    replyErrors.set(char.id, {
      partial: job.text,
      retryAt: Number(error.retryAt)||0,
      offline: navigator.onLine === false,
      message: navigator.onLine === false ? '网络已断开。' : job.timedOut ? '回复超时，请重试。' :
        job.text ? '回复中断，请重试。' : error instanceof TypeError ? '连接失败，请重试。' : error.message
    });
  } finally {
    clearTimeout(timer);
    if (pendingReplies.get(char.id) === job) {
      pendingReplies.delete(char.id);
      refresh();
    }
  }
}

async function readModelReply(response, onDelta) {
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
    let data;
    try { data = await response.json(); } catch (error) { throw new Error('回复中断，请重试。'); }
    const text = data?.text ?? data?.choices?.[0]?.message?.content;
    if (!data || typeof text !== 'string' || !text.trim() || data.error || data.ok === false) throw new Error('没有收到回复，请重试。');
    if (text.length > CHAT_LIMITS.reply) throw new Error('回复过长，请分段继续聊。');
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', text = '', complete = false;
  function consume(line) {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw) return;
    let event;
    try { event = JSON.parse(raw); } catch (error) { throw new Error('回复中断，请重试。'); }
    if (event.error) {
      const error = new Error(text ? '回复中断，请重试。' : '聊天服务暂时繁忙，请重试。');
      error.retryable = !text;
      throw error;
    }
    if (typeof event.delta === 'string') {
      if (text.length + event.delta.length > CHAT_LIMITS.reply) throw new Error('回复过长，请分段继续聊。');
      text += event.delta;
      onDelta(event.delta);
    }
    if (event.done === true) complete = true;
  }
  try {
    while (!complete) {
      const part = await reader.read();
      buffer += decoder.decode(part.value || new Uint8Array(), {stream: !part.done});
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        consume(line);
        if (complete) break;
      }
      if (part.done) break;
    }
    if (!complete && buffer.trim()) consume(buffer);
    if (!complete || !text.trim()) throw new Error('回复中断，请重试。');
    return text;
  } finally {
    // done是完成依据，关闭连接的清理不能再次阻塞已完成的回复。
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function selectFormAvatar(src) {
  roleAvatarUploadVersion++;
  roleAvatarBusy = false;
  byId('createRoleSubmitBtn').disabled = false;
  byId('chooseRoleAvatarBtn').disabled = false;
  selectedFormAvatar = safeAvatar(src);
  byId('roleAvatarPreview').src = selectedFormAvatar;
  byId('roleAvatarStatus').textContent = '';
  presetAvatarPicker.querySelectorAll('.avatar-option').forEach(img => {
    img.classList.toggle('selected', img.dataset.avatar === src);
  });
}

function renderAvatarPicker() {
  presetAvatarPicker.replaceChildren();
  PRESET_CHARACTERS.forEach(char => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'avatar-picker-button';
    button.setAttribute('aria-label', '使用' + char.name + '的头像');
    const img = createAvatar(char.avatar, 'avatar-option', char.name);
    img.dataset.avatar = char.avatar;
    button.appendChild(img);
    button.addEventListener('click', () => {
      roleAvatarUpload.value = '';
      selectFormAvatar(char.avatar);
    });
    presetAvatarPicker.appendChild(button);
  });
  selectFormAvatar(selectedFormAvatar);
}

function openModal(charId = '') {
  const char = characters.find(item => item.id === charId && !item.isPreset);
  if ((!char || char.roleKind !== '3d') && window.Role2DCreator?.open) return window.Role2DCreator.open(charId);
  editingCharacterId = char?.id || '';
  if(!presetAvatarPicker.childElementCount)renderAvatarPicker();
  createRoleForm.reset();
  byId('createRoleTitle').textContent = char ? '编辑3D角色' : '创建3D角色';
  byId('createRoleSubmitBtn').textContent = char ? '保存修改' : '创建角色';
  (byId('createRoleStatus') || byId('roleAvatarStatus')).textContent = '';
  const fields = {roleName: 'name', roleTag: 'tag', roleGreeting: 'greeting', rolePersonality: 'personality', roleGender: 'gender', roleAge: 'age', roleVoice: 'voice', roleInterests: 'interests', roleRelationship: 'relationship'};
  if (char) Object.entries(fields).forEach(([id, key]) => {byId(id).value = char[key] ?? '';});
  selectFormAvatar(char?.avatar || DEFAULT_AVATAR);
  openDialog('createModalOverlay');
}

function closeModal() {
  closeDialog('createModalOverlay');
  createRoleForm.reset();
  editingCharacterId = '';
  selectFormAvatar(PRESET_CHARACTERS[0].avatar);
}

function commitCustomCharacters(incoming, targetId = '') {
  const target = targetId ? characters.find(char => char.id === targetId && !char.isPreset) : null;
  if (targetId && !target) throw new Error('这个自定义角色已不存在，请重新选择。');
  if (targetId && incoming.length !== 1) throw new Error('修改角色时请只填写一个角色。');
  if (targetId && pendingReplies.has(targetId)) throw new Error('角色正在回复，等回复完成后再保存修改。');
  const roles = target ? [{...incoming[0], id: targetId, isPreset: false}] : incoming;
  const ids = new Set(target ? characters.filter(char => char.id !== targetId).map(char => char.id) : characters.map(char => char.id));
  roles.forEach(char => {
    if (!char) throw new Error('请补全角色姓名和性格。');
    if (ids.has(char.id)) throw new Error('角色已经存在。请在“操作角色”中选择它，再保存修改。');
    if (char.roleSource === 'code') {
      if (expandRoleCardText(char.greeting,char).length > CHAT_LIMITS.message) throw new Error('开场白超过聊天接口容量，请缩短后保存。');
      buildSystemPrompt(char);
    }
    ids.add(char.id);
  });
  const previous = {characters, activeCharacterId, chatHistories, roleMemories};
  characters = target ? characters.map(char => char.id === targetId ? roles[0] : char) : characters.concat(roles);
  chatHistories = Object.assign(Object.create(null), chatHistories);
  roleMemories = Object.assign(Object.create(null), roleMemories);
  if (target && target.greeting !== roles[0].greeting) {
    const thread = chatHistories[targetId];
    if (thread?.length === 1 && thread[0].sender === 'bot') {
      chatHistories[targetId] = [{...thread[0],text:expandRoleCardText(roles[0].greeting,roles[0])}];
    }
  }
  switchCharacter(roles[0].id, false);
  if (!saveDataToStorage()) {
    characters = previous.characters;
    chatHistories = previous.chatHistories;
    roleMemories = previous.roleMemories;
    switchCharacter(previous.activeCharacterId, false);
    saveDataToStorage();
    throw new Error('空间不足，角色未保存，请先备份并释放浏览器空间。');
  }
}

function handleCreateRole(event) {
  event.preventDefault();
  if (roleAvatarBusy) return;
  const existing = characters.find(char => char.id === editingCharacterId && !char.isPreset);
  const char = normalizeCustomCharacter({
    ...existing,
    id: editingCharacterId || 'custom_' + makeId(),
    ...(window.RoleCreatorWizard?.readRecipe?{visualRecipe:window.RoleCreatorWizard.readRecipe()}:{}),
    name: byId('roleName').value, tag: byId('roleTag').value,
    greeting: byId('roleGreeting').value, personality: byId('rolePersonality').value,
    gender: byId('roleGender').value, age: byId('roleAge').value,
    voice: byId('roleVoice').value, interests: byId('roleInterests').value,
    relationship: byId('roleRelationship').value,
    avatar: selectedFormAvatar
  });
  if (!char) return;
  try {
    commitCustomCharacters([char], editingCharacterId);
    closeModal();
  } catch (error) {
    (byId('createRoleStatus') || byId('roleAvatarStatus')).textContent = error.message;
  }
}

async function readAlbumAvatar(file) {
  if (!file || (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|avif|heic|heif)$/i.test(file.name)) || file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
    throw new Error('请选择相册里的照片。');
  }
  if (file.size > 20 * 1024 * 1024) throw new Error('这张照片超过20MB，请换一张较小的照片。');
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('照片无法读取，请换一张。'));
      img.src = objectUrl;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error('照片没有有效尺寸，请重新选择。');
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 384;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('手机暂时无法处理照片，请重试。');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 384, 384);
    context.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 384, 384);
    let result = canvas.toDataURL('image/jpeg', 0.86);
    if (result.length > MAX_AVATAR_DATA_LENGTH) result = canvas.toDataURL('image/jpeg', 0.65);
    if (result.length > MAX_AVATAR_DATA_LENGTH || !result.startsWith('data:image/jpeg;base64,')) throw new Error('照片处理失败，请换一张照片重试。');
    return result;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function handleRoleAvatarUpload() {
  const file = roleAvatarUpload.files[0];
  if (!file) return;
  const version = ++roleAvatarUploadVersion;
  roleAvatarBusy = true;
  byId('createRoleSubmitBtn').disabled = true;
  byId('roleAvatarStatus').textContent = '';
  byId('chooseRoleAvatarBtn').disabled = true;
  try {
    const avatar = await readAlbumAvatar(file);
    if (version !== roleAvatarUploadVersion) return;
    selectFormAvatar(avatar);
  } catch (error) {
    if (version === roleAvatarUploadVersion) byId('roleAvatarStatus').textContent = error.message;
  } finally {
    if (version === roleAvatarUploadVersion) {
      roleAvatarBusy = false;
      byId('createRoleSubmitBtn').disabled = false;
    }
    byId('chooseRoleAvatarBtn').disabled = false;
    roleAvatarUpload.value = '';
  }
}

function updateUserAvatarPreview() {
  byId('userAvatarPreview').src = userAvatar;
}

function renderEmojiPicker() {
  const picker = byId('emojiPicker');
  ['😊', '🥰', '😘', '😏', '😎', '😂', '🥺', '😢', '😤', '❤️', '💕', '🤗', '🫶', '👍', '🌹', '✨'].forEach(emoji => {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = emoji; button.setAttribute('aria-label', '插入表情' + emoji);
    button.addEventListener('click', () => {
      userInput.setRangeText(emoji, userInput.selectionStart, userInput.selectionEnd, 'end');
      userInput.dispatchEvent(new Event('input'));
      userInput.focus();
    });
    picker.appendChild(button);
  });
}

function openDialog(id) {
  const overlay = byId(id);
  if (!overlay.classList.contains('active')) dialogReturnFocus.set(id, document.activeElement);
  overlay.classList.add('active');
  overlay.setAttribute('aria-hidden', 'false');
  document.querySelector('.app-container').inert = true;
  const dialog = overlay.querySelector('.modal');
  dialog.tabIndex = -1;
  dialog.focus({preventScroll: true});
}

function closeDialog(id) {
  const overlay = byId(id);
  if (!overlay.classList.contains('active')) return;
  overlay.classList.remove('active');
  const otherDialog = document.querySelector('.modal-overlay.active');
  document.querySelector('.app-container').inert = !!otherDialog;
  if (otherDialog) otherDialog.querySelector('.modal').focus({preventScroll: true});
  else restoreInterfaceFocus(dialogReturnFocus.get(id));
  overlay.setAttribute('aria-hidden', 'true');
  dialogReturnFocus.delete(id);
}

function openMemoryModal() {
  closeSidebar();
  byId('playerName').value = playerProfile.name;
  byId('playerAbout').value = playerProfile.about;
  const char = characters.find(item => item.id === activeCharacterId);
  byId('rolePreferencesLabel').textContent = '希望' + char.name + '怎么和你相处';
  byId('rolePreferences').value = '';
  byId('memoryStatus').textContent = '';
  renderMemoryFacts();
  openDialog('memoryModalOverlay');
}

function renderMemoryFacts() {
  const box = byId('memoryFacts');
  box.replaceChildren();
  const memory = roleMemories[activeCharacterId];
  const entries = memory.facts.map((fact, index) => ({text: fact.text, key: 'facts', index})).concat(memory.preferences.map((text, index) => ({text, key: 'preferences', index})));
  byId('forgetRoleMemoryBtn').hidden = entries.length === 0;
  entries.slice(-25).forEach(entry => {
    const row = document.createElement('div'); row.className = 'memory-fact';
    const text = document.createElement('span'); text.textContent = entry.text;
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'tool-btn'; remove.textContent = '忘掉';
    remove.addEventListener('click', () => {memory[entry.key].splice(entry.index, 1); saveDataToStorage(); renderMemoryFacts();});
    row.append(text, remove); box.appendChild(row);
  });
}

function savePlayerProfile() {
  playerProfile.name = byId('playerName').value.trim().slice(0, 24);
  playerProfile.about = byId('playerAbout').value.trim().slice(0, 600);
  const saved = saveDataToStorage();
  byId('memoryStatus').textContent = saved ? '' : '空间不足，资料未保存。';
  if (saved) closeDialog('memoryModalOverlay');
}

function saveRolePreferences() {
  const value = byId('rolePreferences').value.trim();
  if (!value) return;
  const memory = roleMemories[activeCharacterId];
  memory.preferences.push(value.slice(0, 600));
  memory.preferences = memory.preferences.slice(-16);
  const saved = saveDataToStorage(); renderMemoryFacts();
  byId('rolePreferences').value = '';
  byId('memoryStatus').textContent = saved ? '' : '空间不足，偏好未保存。';
  if (saved) closeDialog('memoryModalOverlay');
}

function forgetRoleMemory() {
  if (!confirm('清除这个角色的记忆？')) return;
  roleMemories[activeCharacterId] = ROLE_MEMORY.normalize(null);
  previousVisits[activeCharacterId] = '';
  saveDataToStorage(); renderMemoryFacts();
}

function openRoleDetails() {
  const char = characters.find(item => item.id === activeCharacterId);
  if(window.RoleHome?.show?.(char))return;
  byId('roleDetailsTitle').textContent = char.name + '的人设';
  const box = byId('roleDetailsContent'); box.replaceChildren();
  if(!char.isPreset&&char.roleKind==='3d'&&window.RoleCreatorWizard){
    const r=window.RoleVisualRecipe.forCharacter(char),tabs=document.createElement('div'),content=document.createElement('div');
    tabs.className='cw-tabs';
    const show=tab=>{
      content.replaceChildren();
      const rows=tab==='外观'?[['人物类型',r.archetype,1],['肤色',r.skin,1],['脸型',r.face,2],['发型',r.hair,2],['头发颜色',r.hairColor,2],['眼睛颜色',r.eyeColor,2],['体型',r.body,3],['胸部',r.bodyDetails.chestSize,3],['身高',r.heightCm+' cm',3],['体重',r.weightJin+' 斤',3],['服装',r.outfit,1]]:[['声音',r.voiceStyle,4],['个性',r.personality.join('、'),4],['职业',r.profession||'未填写',4],['关系',r.relationship,4],['爱好',char.interests||'未填写',4],['问候语',char.greeting,4],['场景',r.scene||'未填写',4]];
      for(const [label,value,step] of rows){const button=document.createElement('button');button.type='button';button.className='cw-detail';button.textContent=label+'：'+value+' ›';button.addEventListener('click',()=>{closeDialog('roleDetailsOverlay');openModal(char.id);requestAnimationFrame(()=>window.RoleCreatorWizard.goTo(step));});content.appendChild(button);}
    };
    for(const name of ['外观','个性']){const button=document.createElement('button');button.type='button';button.className='btn btn-outline';button.textContent=name;button.addEventListener('click',()=>show(name));tabs.appendChild(button);}
    box.append(tabs,content);show('外观');openDialog('roleDetailsOverlay');return;
  }
  box.appendChild(createAvatar(char.avatar, 'avatar', char.name));
  [char.tag + ' · ' + char.age + '岁', '聊天风格：' + ROLE_CHAT_STYLES[chatStyle].label, char.isPreset ? char.personality.split('。')[0] + '。' : char.personality, char.background, char.interests ? '爱好：' + char.interests : ''].filter(Boolean).forEach(text => {
    const p = document.createElement('p'); p.textContent = text; box.appendChild(p);
  });
  if (!char.isPreset) {
    const actions = document.createElement('div');
    actions.className = 'role-edit-actions';
    [['编辑角色', () => openModal(char.id)], ['编辑代码', () => openRoleCodeEditor(char.id)]].forEach(([label, edit]) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'btn btn-outline'; button.textContent = label;
      button.addEventListener('click', () => {closeDialog('roleDetailsOverlay'); edit();});
      actions.appendChild(button);
    });
    box.appendChild(actions);
  }
  openDialog('roleDetailsOverlay');
}

function buildBackup() {
  return {format: 'liaotian123-backup', version: 1, savedAt: new Date().toISOString(), profile: playerProfile, userAvatar, chatStyle, characters: characters.filter(char => !char.isPreset), histories: chatHistories, memories: roleMemories};
}

async function saveBackup() {
  const contents = JSON.stringify(buildBackup(), null, 2);
  const name = 'liaotian123-' + new Date().toISOString().slice(0, 10) + '-backup.json';
  const file = new File([contents], name, {type: 'application/json'});
  const status = byId('memoryStatus');
  status.textContent = '';
  if (navigator.canShare?.({files: [file]})) {
    try {
      await navigator.share({files: [file], title: '记忆备份'});
      return;
    } catch (error) {if (error.name === 'AbortError') return;}
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function restoreBackup() {
  const input = byId('backupUpload'), file = input.files[0], status = byId('memoryStatus');
  if (!file) return;
  status.textContent = '';
  try {
    if (file.size > 15 * 1024 * 1024) throw new Error('备份文件不能超过15MB。');
    const backup = JSON.parse(await file.text());
    if (!backup || backup.format !== 'liaotian123-backup' || backup.version !== 1 || !Array.isArray(backup.characters) || !backup.histories || typeof backup.histories !== 'object') throw new Error('备份文件格式不对。');
    const imported = backup.characters.map(normalizeCustomCharacter);
    if (imported.some(char => !char)) throw new Error('备份中的角色资料不完整。');
    if (pendingReplies.size) throw new Error('请等回复结束再恢复记忆。');
    const all = characters.concat(imported.filter(char => !characters.some(old => old.id === char.id)));
    all.forEach(char => {
      const incoming = backup.histories[char.id];
      if (Array.isArray(incoming)) {
        const ids = new Set();
        chatHistories[char.id] = incoming.concat(chatHistories[char.id] || []).filter(msg => {
          if (!msg || typeof msg.text !== 'string' || !['bot', 'user'].includes(msg.sender) || typeof msg.id !== 'string' || ids.has(msg.id)) return false;
          ids.add(msg.id); return true;
        }).map(msg => ({id: msg.id, sender: msg.sender, text: msg.text.slice(0, CHAT_LIMITS.message), timestamp: String(msg.timestamp || '').slice(0, 20), createdAt: String(msg.createdAt || '').slice(0, 30),...(validPortraitMessage(msg,char)?{kind:'portrait',imagePath:msg.imagePath}:{})}));
      }
      const incomingMemory = ROLE_MEMORY.normalize(backup.memories?.[char.id]);
      const old = roleMemories[char.id] || ROLE_MEMORY.normalize(null);
      const seen = new Set();
      incomingMemory.facts = incomingMemory.facts.concat(old.facts).filter(fact => {if (seen.has(fact.text)) return false; seen.add(fact.text); return true;}).slice(-80);
      incomingMemory.preferences = [...new Set(incomingMemory.preferences.concat(old.preferences))].slice(-16);
      if (old.lastSeen > incomingMemory.lastSeen) incomingMemory.lastSeen = old.lastSeen;
      incomingMemory.visits = Math.max(incomingMemory.visits, old.visits);
      roleMemories[char.id] = incomingMemory; previousVisits[char.id] = incomingMemory.lastSeen;
    });
    characters = all;
    if (backup.profile && typeof backup.profile === 'object') playerProfile = {id: typeof backup.profile.id === 'string' ? backup.profile.id.slice(0, 80) : playerProfile.id, name: String(backup.profile.name || '').slice(0, 24), about: String(backup.profile.about || '').slice(0, 600)};
    userAvatar = safeAvatar(backup.userAvatar, DEFAULT_USER_AVATAR);
    if (typeof backup.chatStyle === 'string' && Object.hasOwn(ROLE_CHAT_STYLES, backup.chatStyle)) chatStyle = backup.chatStyle;
    byId('chatStyle').value = chatStyle;
    try {localStorage.setItem('liaotian_user_avatar', userAvatar);} catch (error) {}
    updateUserAvatarPreview(); switchCharacter(activeCharacterId); openMemoryModal();
    closeDialog('memoryModalOverlay');
  } catch (error) {status.textContent = error instanceof SyntaxError ? '备份文件格式不对。' : error.message;}
  finally {input.value = '';}
}

async function handleUserAvatarUpload() {
  const file = userAvatarUpload.files[0];
  if (!file) return;
  const version = ++userAvatarUploadVersion;
  const status = byId('avatarUploadStatus');
  status.textContent = '';
  byId('changeUserAvatarBtn').disabled = true;
  try {
    const avatar = await readAlbumAvatar(file);
    if (version !== userAvatarUploadVersion) return;
    userAvatar = avatar;
    updateUserAvatarPreview();
    renderMessages();
    try {
      localStorage.setItem('liaotian_user_avatar', userAvatar);
    } catch (error) {
      status.textContent = '空间不足，头像未保存。';
    }
  } catch (error) {
    if (version === userAvatarUploadVersion) status.textContent = error.message;
  } finally {
    if (version === userAvatarUploadVersion) byId('changeUserAvatarBtn').disabled = false;
    userAvatarUpload.value = '';
  }
}

function clearCurrentChat() {
  const char = characters.find(item => item.id === activeCharacterId);
  if (!char || !confirm('确定要清空与“' + char.name + '”的聊天记录吗？')) return;
  cancelReply(char.id);
  chatHistories[char.id] = [{id: makeId(), sender: 'bot', text: expandRoleCardText(char.greeting,char), timestamp: getCurrentTime()}];
  saveDataToStorage();
  renderMessages();
  updateComposer();
}

function scrollToBottom() {
  requestAnimationFrame(() => { messagesContainer.scrollTop = messagesContainer.scrollHeight; });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once: true});
else init();
