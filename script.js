/* ==========================================================================
   AETHER AI — script.js

   BACKEND INTEGRATION
   -------------------
   The page sends a POST request to the endpoint in CONFIG.apiUrl (or the one
   saved in Settings) with this JSON body:

     {
       "model":        "<apiModelId of the selected model>",
       "system":       "<custom instructions, may be empty>",
       "messages":     [{ "role": "user" | "assistant", "content": "..." }],
       "attachments":  [{ "name", "type", "dataUrl" }],   // images only
       "stream":       true
     }

   The server may answer in either of two ways:
     - A streamed plain-text body (Content-Type: text/plain). Chunks are
       shown as they arrive.
     - A JSON body ({ "reply": "..." } or { "content": "..." }).

   API keys must stay on the server. Never place them in this file.
   Until an endpoint is configured, the page says so and sends nothing.
   ========================================================================== */

(() => {
  'use strict';

  /* ---------- Configuration ---------- */

  const CONFIG = {
    // Placeholder: set your backend URL here, or enter it in Settings.
    apiUrl: '',
    // Model identifiers are configurable. They are passed to the backend
    // as the "model" parameter when the user switches models.
    models: {
      'nova-5.5': {
        label: 'NOVA 5.5',
        sub: 'Fast',
        apiModelId: 'claude-haiku-5-5',
      },
      'flux-5.6': {
        label: 'FLUX 5.6',
        sub: 'Advanced',
        apiModelId: 'claude-sonnet-5-6',
      },
    },
    storageKey: 'aether.v1',
    maxTextFileBytes: 200 * 1024,
    maxImageBytes: 6 * 1024 * 1024,
    maxAttachments: 5,
    suggestions: [
      { title: 'Explain a concept', prompt: 'Explain how a neural network learns, in plain language.' },
      { title: 'Review my code', prompt: 'Review this function for bugs and suggest a cleaner version:\n\nfunction avg(a) {\n  let s = 0;\n  for (let i = 0; i <= a.length; i++) s += a[i];\n  return s / a.length;\n}' },
      { title: 'Plan a week', prompt: 'Help me plan a focused week of study for learning SQL, about 45 minutes a day.' },
      { title: 'Draft a message', prompt: 'Draft a short, friendly email asking a colleague to review my pull request by Friday.' },
    ],
  };

  /* ---------- State ---------- */

  const state = {
    chats: [],
    activeId: null,
    model: 'nova-5.5',
    theme: 'dark',
    settings: { apiUrl: '', customInstructions: '', speak: false },
    pending: [],          // attachments waiting to be sent with the next message
    generating: false,
    controller: null,
    editingId: null,
    menuOpenFor: null,
    speechSupported: false,
    ttsSupported: 'speechSynthesis' in window,
  };

  /* ---------- DOM references ---------- */

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const els = {
    app: $('#app'),
    scrim: $('#scrim'),
    sidebar: $('#sidebar'),
    closeSidebarBtn: $('#closeSidebarBtn'),
    newChatBtn: $('#newChatBtn'),
    searchInput: $('#searchInput'),
    historyList: $('#historyList'),
    profileBtn: $('#profileBtn'),
    openSettingsBtn: $('#openSettingsBtn'),
    menuBtn: $('#menuBtn'),
    modelBtn: $('#modelBtn'),
    modelName: $('#modelName'),
    modelSub: $('#modelSub'),
    modelMenu: $('#modelMenu'),
    themeBtn: $('#themeBtn'),
    chatMenuBtn: $('#chatMenuBtn'),
    chatMenu: $('#chatMenu'),
    welcome: $('#welcome'),
    welcomeTitle: $('#welcomeTitle'),
    suggestions: $('#suggestions'),
    thread: $('#thread'),
    input: $('#input'),
    attachments: $('#attachments'),
    attachBtn: $('#attachBtn'),
    attachMenu: $('#attachMenu'),
    voiceBtn: $('#voiceBtn'),
    sendBtn: $('#sendBtn'),
    stopBtn: $('#stopBtn'),
    hint: $('#hint'),
    fileInput: $('#fileInput'),
    imageInput: $('#imageInput'),
    settingsModal: $('#settingsModal'),
    apiUrlInput: $('#apiUrlInput'),
    instructionsInput: $('#instructionsInput'),
    speakToggle: $('#speakToggle'),
    clearAllBtn: $('#clearAllBtn'),
    settingsSave: $('#settingsSave'),
    renameModal: $('#renameModal'),
    renameInput: $('#renameInput'),
    renameSave: $('#renameSave'),
    toast: $('#toast'),
    avatarTpl: $('#avatarTpl'),
  };

  /* ---------- Utilities ---------- */

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => els.toast.classList.remove('show'), 1800);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      showToast('Copied');
    } catch (err) {
      showToast('Copy failed. Select the text and copy it manually.');
    }
  }

  function autoTitle(text) {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return 'New chat';
    return clean.length > 48 ? clean.slice(0, 48).trimEnd() + '…' : clean;
  }

  function isNearBottom(el, px = 140) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < px;
  }
    /* ---------- Storage ---------- */

  function loadState() {
    try {
      const raw = localStorage.getItem(CONFIG.storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.chats)) state.chats = saved.chats;
      if (saved.model && CONFIG.models[saved.model]) state.model = saved.model;
      if (saved.theme === 'light' || saved.theme === 'dark') state.theme = saved.theme;
      if (saved.settings) state.settings = { ...state.settings, ...saved.settings };
    } catch (err) {
      console.warn('AETHER: saved data could not be read, starting fresh.', err);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(CONFIG.storageKey, JSON.stringify({
        chats: state.chats,
        model: state.model,
        theme: state.theme,
        settings: state.settings,
      }));
    } catch (err) {
      showToast('Storage is full. Delete older chats to keep saving.');
    }
  }

  /* ---------- Chats ---------- */

  function activeChat() {
    return state.chats.find((c) => c.id === state.activeId) || null;
  }

  function createChat() {
    const chat = {
      id: uid(),
      title: 'New chat',
      created: Date.now(),
      updated: Date.now(),
      messages: [],
    };
    state.chats.unshift(chat);
    state.activeId = chat.id;
    return chat;
  }

  function ensureActiveChat() {
    return activeChat() || createChat();
  }

  function deleteChat(id) {
    state.chats = state.chats.filter((c) => c.id !== id);
    if (state.activeId === id) {
      state.activeId = state.chats[0] ? state.chats[0].id : null;
    }
    saveState();
    renderAll();
  }

  function touchChat(chat) {
    chat.updated = Date.now();
    state.chats.sort((a, b) => b.updated - a.updated);
  }

  function newChat() {
    if (state.generating) stopGenerating();
    const current = activeChat();
    if (current && current.messages.length === 0) {
      renderAll();
      els.input.focus();
      return;
    }
    createChat();
    state.pending = [];
    state.editingId = null;
    saveState();
    renderAll();
    closeSidebarOnMobile();
    els.input.focus();
  }

  function selectChat(id) {
    if (state.generating) stopGenerating();
    state.activeId = id;
    state.editingId = null;
    saveState();
    renderAll();
    closeSidebarOnMobile();
  }

  /* ---------- Markdown ---------- */

  function inlineMarkdown(text) {
    const codes = [];
    let out = text.replace(/`([^`\n]+)`/g, (_, code) => {
      codes.push(code);
      return `@@IC${codes.length - 1}@@`;
    });
    out = escapeHtml(out);
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    out = out.replace(/@@IC(\d+)@@/g, (_, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`);
    return out;
  }

  function highlightCode(code) {
    const pattern = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`)|(\b\d+(?:\.\d+)?\b)|(\b(?:function|const|let|var|return|if|else|for|while|class|import|from|export|async|await|try|catch|def|new|this|true|false|null|None|True|False|self|print|public|private|static)\b)/g;
    let html = '';
    let last = 0;
    let match;
    while ((match = pattern.exec(code)) !== null) {
      html += escapeHtml(code.slice(last, match.index));
      const cls = match[1] ? 'tok-com' : match[2] ? 'tok-str' : match[3] ? 'tok-num' : 'tok-kw';
      html += `<span class="${cls}">${escapeHtml(match[0])}</span>`;
      last = pattern.lastIndex;
    }
    return html + escapeHtml(code.slice(last));
  }

  function codeBlockHtml(lang, code) {
    const label = escapeHtml(lang || 'code');
    return `<div class="codeblock">
      <div class="codeblock-head"><span>${label}</span>
        <button class="copy-code" type="button" data-code="${escapeHtml(code)}">Copy code</button>
      </div>
      <pre><code>${highlightCode(code)}</code></pre>
    </div>`;
  }

  function renderMarkdown(source) {
    const blocks = [];
    const text = String(source || '').replace(/\r\n/g, '\n').replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      blocks.push({ lang, code: code.replace(/\n$/, '') });
      return `\n@@CB${blocks.length - 1}@@\n`;
    });

    const out = [];
    let list = null;
    let paragraph = [];

    const flushParagraph = () => {
      if (paragraph.length) {
        out.push(`<p>${inlineMarkdown(paragraph.join(' '))}</p>`);
        paragraph = [];
      }
    };
    const closeList = () => {
      if (list) {
        out.push(`</${list}>`);
        list = null;
      }
    };

    for (const raw of text.split('\n')) {
      const line = raw.trimEnd();
      let m;
      if ((m = line.match(/^@@CB(\d+)@@$/))) {
        flushParagraph(); closeList();
        const block = blocks[Number(m[1])];
        out.push(codeBlockHtml(block.lang, block.code));
      } else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
        flushParagraph(); closeList();
        const level = m[1].length + 2;
        out.push(`<h${level}>${inlineMarkdown(m[2])}</h${level}>`);
      } else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
        flushParagraph();
        if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
        out.push(`<li>${inlineMarkdown(m[1])}</li>`);
      } else if ((m = line.match(/^\s*\d+\.\s+(.*)$/))) {
        flushParagraph();
        if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
        out.push(`<li>${inlineMarkdown(m[1])}</li>`);
      } else if ((m = line.match(/^>\s?(.*)$/))) {
        flushParagraph(); closeList();
        out.push(`<blockquote>${inlineMarkdown(m[1])}</blockquote>`);
      } else if (!line.trim()) {
        flushParagraph(); closeList();
      } else {
        closeList();
        paragraph.push(line.trim());
      }
    }
    flushParagraph();
    closeList();
    return out.join('');
  }

  function plainTextHtml(text) {
    return escapeHtml(text).replace(/\n/g, '<br>');
  }
    /* ---------- Avatar ---------- */

  function mountAvatars() {
    $$('[data-avatar-slot]').forEach((slot) => {
      if (slot.dataset.mounted) return;
      const wrapper = document.createElement('div');
      wrapper.className = 'aether-avatar';
      wrapper.dataset.state = 'idle';
      wrapper.innerHTML = els.avatarTpl.innerHTML;
      slot.appendChild(wrapper);
      slot.dataset.mounted = 'true';
    });
  }

  let avatarTimer = null;

  // Sets the avatar state on every instance. Transient states (happy, error)
  // return to idle on their own.
  function setAvatar(stateName, revertMs = 0) {
    clearTimeout(avatarTimer);
    $$('.aether-avatar').forEach((el) => {
      el.dataset.state = stateName;
    });
    if (revertMs) {
      avatarTimer = setTimeout(() => setAvatar('idle'), revertMs);
    }
  }

  /* ---------- Rendering ---------- */

  function greeting() {
    const hour = new Date().getHours();
    if (hour < 5) return 'Still up?';
    if (hour < 12) return 'Good morning.';
    if (hour < 18) return 'Good afternoon.';
    return 'Good evening.';
  }

  function renderModel() {
    const model = CONFIG.models[state.model];
    els.modelName.textContent = model.label;
    els.modelSub.textContent = model.sub;
    $$('[data-model]', els.modelMenu).forEach((btn) => {
      const selected = btn.dataset.model === state.model;
      btn.setAttribute('aria-selected', String(selected));
    });
  }

  function renderTheme() {
    document.documentElement.dataset.theme = state.theme;
    els.themeBtn.setAttribute('aria-label', state.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  }

  function renderSuggestions() {
    els.suggestions.innerHTML = '';
    CONFIG.suggestions.forEach((item, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'suggestion';
      btn.dataset.index = String(index);
      btn.innerHTML = `<span>${escapeHtml(item.title)}</span>${escapeHtml(item.prompt.split('\n')[0].slice(0, 90))}`;
      els.suggestions.appendChild(btn);
    });
  }

  function renderHistory() {
    const query = els.searchInput.value.trim().toLowerCase();
    const visible = state.chats.filter((chat) => {
      if (!query) return true;
      if (chat.title.toLowerCase().includes(query)) return true;
      return chat.messages.some((m) => m.content.toLowerCase().includes(query));
    });

    els.historyList.innerHTML = '';
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.className = 'history-empty';
      empty.textContent = query ? 'No chats match your search.' : 'Your chats will appear here.';
      els.historyList.appendChild(empty);
      return;
    }

    visible.forEach((chat) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'history-item' + (chat.id === state.activeId ? ' active' : '');
      btn.dataset.chatId = chat.id;
      btn.innerHTML = `<span class="history-title">${escapeHtml(chat.title)}</span>`;
      btn.setAttribute('aria-current', chat.id === state.activeId ? 'true' : 'false');
      els.historyList.appendChild(btn);
    });
  }

  function renderAttachments() {
    els.attachments.innerHTML = '';
    state.pending.forEach((item, index) => {
      const chip = document.createElement('div');
      chip.className = 'file-chip';
      const thumb = item.kind === 'image' ? `<img src="${item.dataUrl}" alt="">` : '';
      chip.innerHTML = `${thumb}<span class="file-chip-name">${escapeHtml(item.name)}</span>
        <button type="button" data-remove="${index}" aria-label="Remove ${escapeHtml(item.name)}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>`;
      els.attachments.appendChild(chip);
    });
  }

  function buildMessage(message, chat) {
    const article = document.createElement('article');
    article.className = `msg msg-${message.role}`;
    article.dataset.id = message.id;

    if (message.role === 'assistant') {
      const avatar = document.createElement('div');
      avatar.className = 'msg-avatar avatar-slot';
      avatar.dataset.avatarSlot = '';
      avatar.dataset.size = 'sm';
      article.appendChild(avatar);
      const wrapper = document.createElement('div');
      wrapper.className = 'aether-avatar';
      wrapper.dataset.state = state.generating && message.streaming ? (message.content ? 'speaking' : 'thinking') : 'idle';
      wrapper.innerHTML = els.avatarTpl.innerHTML;
      avatar.appendChild(wrapper);
      avatar.dataset.mounted = 'true';
    }

    const col = document.createElement('div');
    col.className = 'msg-col';

    if (message.attachments && message.attachments.length) {
      message.attachments.forEach((att) => {
        const tag = document.createElement('div');
        tag.className = 'msg-file';
        tag.innerHTML = att.kind === 'image'
          ? `<img src="${att.dataUrl}" alt="${escapeHtml(att.name)}">`
          : `<span>${escapeHtml(att.name)}</span>`;
        col.appendChild(tag);
      });
    }

    if (state.editingId === message.id && message.role === 'user') {
      col.appendChild(buildEditor(message));
    } else {
      const body = document.createElement('div');
      body.className = 'msg-body' + (message.streaming ? ' streaming' : '');
      body.dataset.bodyId = message.id;
      if (message.role === 'assistant') {
        body.innerHTML = message.content
          ? renderMarkdown(message.content)
          : (message.streaming ? '<div class="typing" aria-label="Thinking"><i></i><i></i><i></i></div>' : '');
      } else {
        body.innerHTML = plainTextHtml(message.content);
      }
      col.appendChild(body);
    }

    if (message.error) {
      const notice = document.createElement('div');
      notice.className = 'notice';
      notice.innerHTML = `<span>${escapeHtml(message.errorText || 'Something went wrong.')}</span>
        <button type="button" data-action="retry">Try again</button>`;
      col.appendChild(notice);
    }

    if (message.stopped) {
      const tag = document.createElement('span');
      tag.className = 'msg-tag';
      tag.textContent = 'Stopped';
      col.appendChild(tag);
    }

    if (!message.streaming && state.editingId !== message.id) {
      col.appendChild(buildActions(message));
    }

    article.appendChild(col);
    return article;
  }

  function buildActions(message) {
    const row = document.createElement('div');
    row.className = 'msg-actions';
    const actions = message.role === 'user'
      ? [['edit', 'Edit'], ['copy', 'Copy']]
      : [['copy', 'Copy'], ['regenerate', 'Regenerate']];
    if (message.role === 'assistant' && state.ttsSupported && message.content) {
      actions.push(['speak', 'Listen']);
    }
    actions.forEach(([action, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'act-btn';
      btn.dataset.action = action;
      btn.textContent = label;
      row.appendChild(btn);
    });
    return row;
  }

  function buildEditor(message) {
    const wrap = document.createElement('div');
    wrap.className = 'edit-wrap';
    wrap.innerHTML = `<textarea class="edit-area" aria-label="Edit message"></textarea>
      <div class="edit-actions">
        <button class="ghost-btn" type="button" data-action="cancel-edit">Cancel</button>
        <button class="primary-btn" type="button" data-action="save-edit">Save and send</button>
      </div>`;
    const area = wrap.querySelector('textarea');
    area.value = message.content;
    setTimeout(() => {
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    }, 0);
    return wrap;
  }

  function renderThread() {
    const chat = activeChat();
    const hasMessages = Boolean(chat && chat.messages.length);
    els.welcome.hidden = hasMessages;
    els.thread.hidden = !hasMessages;
    els.thread.innerHTML = '';
    if (!hasMessages) return;

    const inner = document.createElement('div');
    inner.className = 'thread-inner';
    chat.messages.forEach((message) => inner.appendChild(buildMessage(message, chat)));
    els.thread.appendChild(inner);
    els.thread.scrollTop = els.thread.scrollHeight;
  }

  function renderComposer() {
    const hasText = els.input.value.trim().length > 0;
    els.sendBtn.disabled = !(hasText || state.pending.length) || state.generating;
    els.sendBtn.hidden = state.generating;
    els.stopBtn.hidden = !state.generating;
    els.voiceBtn.hidden = !state.speechSupported;
    els.hint.textContent = state.generating
      ? 'AETHER is replying. Press Esc or the stop button to halt.'
      : 'Enter to send. Shift + Enter for a new line.';
  }

  function renderAll() {
    renderModel();
    renderTheme();
    renderHistory();
    renderThread();
    renderAttachments();
    renderComposer();
    const chat = activeChat();
    if (chat) {
      els.welcomeTitle.textContent = chat.messages.length ? chat.title : greeting();
    } else {
      els.welcomeTitle.textContent = greeting();
    }
  }

  /* Partial update while streaming, to avoid rebuilding the whole thread. */
  let bodyFrame = null;
  function scheduleBodyUpdate(message) {
    if (bodyFrame) return;
    bodyFrame = requestAnimationFrame(() => {
      bodyFrame = null;
      const body = els.thread.querySelector(`[data-body-id="${message.id}"]`);
      if (!body) return;
      const stick = isNearBottom(els.thread);
      body.classList.toggle('streaming', Boolean(message.streaming));
      body.innerHTML = message.content
        ? renderMarkdown(message.content)
        : '<div class="typing" aria-label="Thinking"><i></i><i></i><i></i></div>';
      if (stick) els.thread.scrollTop = els.thread.scrollHeight;
    });
  }

  /* ---------- Sidebar and menus ---------- */

  const isMobile = () => window.matchMedia('(max-width: 820px)').matches;

  function toggleSidebar() {
    if (isMobile()) {
      els.app.classList.toggle('sidebar-open');
    } else {
      els.app.classList.toggle('sidebar-collapsed');
    }
  }

  function closeSidebarOnMobile() {
    if (isMobile()) els.app.classList.remove('sidebar-open');
  }

  function closeMenus() {
    [els.modelMenu, els.chatMenu, els.attachMenu].forEach((m) => m.classList.remove('open'));
    els.modelBtn.setAttribute('aria-expanded', 'false');
    els.chatMenuBtn.setAttribute('aria-expanded', 'false');
    els.attachBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleMenu(menu, button) {
    const willOpen = !menu.classList.contains('open');
    closeMenus();
    if (willOpen) {
      menu.classList.add('open');
      button.setAttribute('aria-expanded', 'true');
    }
  }

  function openModal(modal) {
    modal.classList.add('open');
    const focusable = modal.querySelector('input, textarea, button:not([data-close-modal])');
    if (focusable) setTimeout(() => focusable.focus(), 30);
  }

  function closeModal(modal) {
    modal.classList.remove('open');
  }

  function closeAllModals() {
    closeModal(els.settingsModal);
    closeModal(els.renameModal);
  }

  /* ---------- Settings, theme, model ---------- */

  function openSettings() {
    els.apiUrlInput.value = state.settings.apiUrl || '';
    els.instructionsInput.value = state.settings.customInstructions || '';
    els.speakToggle.checked = Boolean(state.settings.speak);
    els.speakToggle.disabled = !state.ttsSupported;
    openModal(els.settingsModal);
  }

  function saveSettings() {
    const url = els.apiUrlInput.value.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      showToast('The endpoint must start with http:// or https://');
      return;
    }
    state.settings.apiUrl = url;
    state.settings.customInstructions = els.instructionsInput.value.trim();
    state.settings.speak = els.speakToggle.checked && state.ttsSupported;
    saveState();
    closeModal(els.settingsModal);
    showToast('Settings saved');
  }

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    saveState();
    renderTheme();
  }

  function selectModel(modelKey) {
    if (!CONFIG.models[modelKey] || modelKey === state.model) {
      closeMenus();
      return;
    }
    state.model = modelKey;
    saveState();
    renderModel();
    closeMenus();
    const label = CONFIG.models[modelKey].label;
    els.modelBtn.animate(
      [{ transform: 'scale(0.96)' }, { transform: 'scale(1)' }],
      { duration: 220, easing: 'ease-out' }
    );
    showToast(`Switched to ${label}`);
  }

  /* ---------- Speech ---------- */

  let recognition = null;
  let listening = false;

  function setupSpeechRecognition() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    state.speechSupported = Boolean(Recognition);
    if (!Recognition) return;

    recognition = new Recognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;

    let baseText = '';
    recognition.onstart = () => {
      listening = true;
      baseText = els.input.value ? els.input.value.trimEnd() + ' ' : '';
      els.voiceBtn.classList.add('listening');
      els.voiceBtn.setAttribute('aria-label', 'Stop voice input');
    };
    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      els.input.value = baseText + transcript;
      autoGrow();
      renderComposer();
    };
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed') {
        showToast('Microphone access was blocked for this site.');
      } else if (event.error !== 'aborted' && event.error !== 'no-speech') {
        showToast('Voice input stopped. Try again.');
      }
    };
    recognition.onend = () => {
      listening = false;
      els.voiceBtn.classList.remove('listening');
      els.voiceBtn.setAttribute('aria-label', 'Voice input');
      els.input.focus();
    };
  }

  function toggleVoice() {
    if (!recognition) {
      showToast('Voice input is not supported in this browser.');
      return;
    }
    if (listening) {
      recognition.stop();
    } else {
      try {
        recognition.start();
      } catch (err) {
        showToast('Voice input could not start. Try again.');
      }
    }
  }

  function speakText(text) {
    if (!state.ttsSupported) {
      showToast('Read-aloud is not supported in this browser.');
      return;
    }
    window.speechSynthesis.cancel();
    const plain = text
      .replace(/```[\s\S]*?```/g, ' code block. ')
      .replace(/[`*#>_]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    const utterance = new SpeechSynthesisUtterance(plain);
    utterance.onstart = () => setAvatar('speaking');
    utterance.onend = () => setAvatar('idle');
    utterance.onerror = () => setAvatar('idle');
    window.speechSynthesis.speak(utterance);
  }

  /* ---------- Attachments ---------- */

  function readAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
  }

  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(fileList, kind) {
    const files = Array.from(fileList);
    if (!files.length) return;

    if (state.pending.length + files.length > CONFIG.maxAttachments) {
      showToast(`You can attach up to ${CONFIG.maxAttachments} files at once.`);
      return;
    }

    for (const file of files) {
      try {
        if (kind === 'image') {
          if (!file.type.startsWith('image/')) {
            showToast(`${file.name} is not an image.`);
            continue;
          }
          if (file.size > CONFIG.maxImageBytes) {
            showToast(`${file.name} is larger than 6 MB.`);
            continue;
          }
          const dataUrl = await readAsDataUrl(file);
          state.pending.push({ kind: 'image', name: file.name, type: file.type, dataUrl });
        } else {
          if (file.size > CONFIG.maxTextFileBytes) {
            showToast(`${file.name} is larger than 200 KB. Paste the part you need instead.`);
            continue;
          }
          const text = await readAsText(file);
          if (text.includes('\u0000')) {
            showToast(`${file.name} does not look like a text file.`);
            continue;
          }
          state.pending.push({ kind: 'text', name: file.name, type: file.type, text });
        }
      } catch (err) {
        showToast(`${file.name} could not be read.`);
      }
    }
    renderAttachments();
    renderComposer();
  }
    /* ---------- Requests ---------- */

  class ApiError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  function currentEndpoint() {
    return (state.settings.apiUrl || CONFIG.apiUrl || '').trim();
  }

  function buildRequestMessages(chat, beforeMessage) {
    const cutoff = beforeMessage ? chat.messages.indexOf(beforeMessage) : chat.messages.length;
    return chat.messages
      .slice(0, cutoff)
      .filter((m) => !m.error && m.content && m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }));
  }

  async function requestReply(messages, attachments, onChunk, signal) {
    const endpoint = currentEndpoint();
    if (!endpoint) {
      throw new ApiError('not-configured', 'No backend is connected yet. Add your endpoint in Settings to start chatting.');
    }

    const body = {
      model: CONFIG.models[state.model].apiModelId,
      system: state.settings.customInstructions || '',
      messages,
      attachments: attachments.filter((a) => a.kind === 'image').map((a) => ({ name: a.name, type: a.type, dataUrl: a.dataUrl })),
      stream: true,
    };

    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new ApiError('network', 'Could not reach the server. Check your connection and the endpoint in Settings.');
    }

    if (!response.ok) {
      throw new ApiError('http', `The server returned an error (${response.status}). Try again in a moment.`);
    }

    const contentType = response.headers.get('content-type') || '';
    let received = '';

    if (contentType.includes('application/json')) {
      const data = await response.json();
      const text = data.reply ?? data.content ?? data.text ?? '';
      if (typeof text === 'string' && text.trim()) {
        received = text;
        onChunk(text);
      }
    } else if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (chunk) {
          received += chunk;
          onChunk(chunk);
        }
      }
      const tail = decoder.decode();
      if (tail) {
        received += tail;
        onChunk(tail);
      }
    } else {
      const text = await response.text();
      if (text.trim()) {
        received = text;
        onChunk(text);
      }
    }

    if (!received.trim()) {
      throw new ApiError('empty', 'The reply came back empty. Try again or regenerate.');
    }
  }

  /* ---------- Generation ---------- */

  async function generate(chat, assistant, requestMessages, attachments) {
    state.generating = true;
    state.controller = new AbortController();
    assistant.streaming = true;
    assistant.error = false;
    assistant.stopped = false;
    setAvatar('thinking');
    renderComposer();
    scheduleBodyUpdate(assistant);

    let speaking = false;
    const onChunk = (chunk) => {
      if (!speaking) {
        speaking = true;
        setAvatar('speaking');
      }
      assistant.content += chunk;
      scheduleBodyUpdate(assistant);
    };

    try {
      await requestReply(requestMessages, attachments, onChunk, state.controller.signal);
      assistant.streaming = false;
      setAvatar('happy', 2400);
      if (state.settings.speak) speakText(assistant.content);
    } catch (err) {
      assistant.streaming = false;
      if (err.name === 'AbortError') {
        assistant.stopped = true;
        assistant.content = assistant.content.trimEnd();
        setAvatar('idle');
      } else {
        assistant.error = true;
        assistant.errorText = err.message || 'Something went wrong.';
        setAvatar('error', 3000);
      }
    } finally {
      state.generating = false;
      state.controller = null;
      touchChat(chat);
      saveState();
      renderAll();
    }
  }

  function startSend(text, attachments) {
    const chat = ensureActiveChat();
    const user = {
      id: uid(),
      role: 'user',
      content: text,
      attachments: attachments.map((a) => ({ kind: a.kind, name: a.name, dataUrl: a.dataUrl })),
      ts: Date.now(),
    };
    if (!chat.messages.length) chat.title = autoTitle(text || attachments[0]?.name || 'New chat');
    chat.messages.push(user);

    const assistant = { id: uid(), role: 'assistant', content: '', streaming: true, ts: Date.now() };
    chat.messages.push(assistant);

    touchChat(chat);
    saveState();
    renderAll();

    const requestMessages = buildRequestMessages(chat, assistant);
    generate(chat, assistant, requestMessages, attachments);
  }

  function buildOutgoingText(typed, attachments) {
    const parts = [];
    attachments.forEach((a) => {
      if (a.kind === 'text') {
        parts.push(`File: ${a.name}\n\`\`\`\n${a.text}\n\`\`\``);
      }
    });
    if (typed) parts.push(typed);
    return parts.join('\n\n');
  }

  function sendFromComposer() {
    if (state.generating) return;
    const typed = els.input.value.trim();
    if (!typed && !state.pending.length) return;

    const attachments = state.pending;
    const text = buildOutgoingText(typed, attachments);
    state.pending = [];
    els.input.value = '';
    autoGrow();
    startSend(text, attachments);
    closeMenus();
  }

  function stopGenerating() {
    if (state.controller) state.controller.abort();
  }

  function regenerate() {
    const chat = activeChat();
    if (!chat || state.generating) return;
    const lastAssistant = [...chat.messages].reverse().find((m) => m.role === 'assistant');
    if (!lastAssistant) return;
    const index = chat.messages.indexOf(lastAssistant);
    chat.messages.splice(index);
    const assistant = { id: uid(), role: 'assistant', content: '', streaming: true, ts: Date.now() };
    chat.messages.push(assistant);
    renderAll();
    generate(chat, assistant, buildRequestMessages(chat, assistant), []);
  }

  function retryLast() {
    regenerate();
  }

  function saveEdit(messageId, newText) {
    const chat = activeChat();
    if (!chat || state.generating) return;
    const index = chat.messages.findIndex((m) => m.id === messageId);
    if (index === -1) return;
    const text = newText.trim();
    if (!text) {
      showToast('A message cannot be empty.');
      return;
    }
    const message = chat.messages[index];
    message.content = text;
    chat.messages.splice(index + 1);
    state.editingId = null;

    const assistant = { id: uid(), role: 'assistant', content: '', streaming: true, ts: Date.now() };
    chat.messages.push(assistant);
    renderAll();
    generate(chat, assistant, buildRequestMessages(chat, assistant), []);
  }

  /* ---------- Event wiring ---------- */

  function autoGrow() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(els.input.scrollHeight, 200) + 'px';
  }

  function handleThreadClick(event) {
    const copyBtn = event.target.closest('.copy-code');
    if (copyBtn) {
      copyText(copyBtn.dataset.code || '');
      return;
    }

    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) return;
    const article = actionBtn.closest('.msg');
    const chat = activeChat();
    if (!chat) return;
    const message = article ? chat.messages.find((m) => m.id === article.dataset.id) : null;
    const action = actionBtn.dataset.action;

    if (action === 'retry') return retryLast();
    if (action === 'cancel-edit') {
      state.editingId = null;
      return renderAll();
    }
    if (action === 'save-edit') {
      const area = article.querySelector('.edit-area');
      return saveEdit(state.editingId, area ? area.value : '');
    }
    if (!message) return;

    if (action === 'copy') copyText(message.content);
    if (action === 'speak') speakText(message.content);
    if (action === 'regenerate') regenerate();
    if (action === 'edit') {
      state.editingId = message.id;
      renderAll();
    }
  }

  function bindEvents() {
    // Sidebar and topbar
    els.menuBtn.addEventListener('click', toggleSidebar);
    els.closeSidebarBtn.addEventListener('click', () => {
      if (isMobile()) els.app.classList.remove('sidebar-open');
      else els.app.classList.add('sidebar-collapsed');
    });
    els.scrim.addEventListener('click', closeSidebarOnMobile);
    els.newChatBtn.addEventListener('click', newChat);
    els.searchInput.addEventListener('input', renderHistory);
    els.historyList.addEventListener('click', (event) => {
      const item = event.target.closest('[data-chat-id]');
      if (item) selectChat(item.dataset.chatId);
    });
    els.profileBtn.addEventListener('click', openSettings);
    els.openSettingsBtn.addEventListener('click', openSettings);

    // Model selector
    els.modelBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleMenu(els.modelMenu, els.modelBtn);
    });
    els.modelMenu.addEventListener('click', (event) => {
      const option = event.target.closest('[data-model]');
      if (option) selectModel(option.dataset.model);
    });

    // Theme and chat menu
    els.themeBtn.addEventListener('click', toggleTheme);
    els.chatMenuBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!activeChat()) {
        showToast('Start a chat first.');
        return;
      }
      toggleMenu(els.chatMenu, els.chatMenuBtn);
    });
    els.chatMenu.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      closeMenus();
      const chat = activeChat();
      if (!chat) return;
      if (action.dataset.action === 'rename') {
        els.renameInput.value = chat.title;
        openModal(els.renameModal);
      } else if (action.dataset.action === 'delete') {
        if (window.confirm(`Delete "${chat.title}"? This cannot be undone.`)) {
          deleteChat(chat.id);
          showToast('Chat deleted');
        }
      }
    });

    // Rename modal
    els.renameSave.addEventListener('click', () => {
      const chat = activeChat();
      const name = els.renameInput.value.trim();
      if (!chat) return;
      if (!name) {
        showToast('Give the chat a name.');
        return;
      }
      chat.title = name.slice(0, 80);
      saveState();
      closeModal(els.renameModal);
      renderAll();
    });
    els.renameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') els.renameSave.click();
    });

    // Settings modal
    els.settingsSave.addEventListener('click', saveSettings);
    els.clearAllBtn.addEventListener('click', () => {
      if (!state.chats.length) {
        showToast('There are no chats to delete.');
        return;
      }
      if (window.confirm('Delete all chats on this device? This cannot be undone.')) {
        if (state.generating) stopGenerating();
        state.chats = [];
        state.activeId = null;
        saveState();
        closeModal(els.settingsModal);
        renderAll();
        showToast('All chats deleted');
      }
    });

    // Modal close buttons and backdrop
    $$('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => btn.closest('.modal').classList.remove('open'));
    });
    $$('.modal').forEach((modal) => {
      modal.addEventListener('click', (event) => {
        if (event.target === modal) closeModal(modal);
      });
    });

    // Suggestions
    els.suggestions.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-index]');
      if (!btn) return;
      const item = CONFIG.suggestions[Number(btn.dataset.index)];
      if (!item) return;
      els.input.value = item.prompt;
      autoGrow();
      sendFromComposer();
    });

    // Composer
    els.input.addEventListener('input', () => {
      autoGrow();
      renderComposer();
    });
    els.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendFromComposer();
      }
    });
    els.sendBtn.addEventListener('click', sendFromComposer);
    els.stopBtn.addEventListener('click', stopGenerating);
    els.voiceBtn.addEventListener('click', toggleVoice);

    els.attachBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleMenu(els.attachMenu, els.attachBtn);
    });
    els.attachMenu.addEventListener('click', (event) => {
      const option = event.target.closest('[data-action]');
      if (!option) return;
      closeMenus();
      if (option.dataset.action === 'files') els.fileInput.click();
      if (option.dataset.action === 'images') els.imageInput.click();
    });
    els.fileInput.addEventListener('change', (event) => {
      addFiles(event.target.files, 'text');
      event.target.value = '';
    });
    els.imageInput.addEventListener('change', (event) => {
      addFiles(event.target.files, 'image');
      event.target.value = '';
    });
    els.attachments.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-remove]');
      if (!btn) return;
      state.pending.splice(Number(btn.dataset.remove), 1);
      renderAttachments();
      renderComposer();
    });

    // Message thread
    els.thread.addEventListener('click', handleThreadClick);
    els.thread.addEventListener('keydown', (event) => {
      if (event.target.classList.contains('edit-area') && event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        const article = event.target.closest('.msg');
        if (article) saveEdit(state.editingId, event.target.value);
      }
      if (event.target.classList.contains('edit-area') && event.key === 'Escape') {
        state.editingId = null;
        renderAll();
      }
    });

    // Close popovers on outside click
    document.addEventListener('click', closeMenus);

    // Keyboard shortcuts
    document.addEventListener('keydown', (event) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        newChat();
        return;
      }
      if (mod && event.key === '/') {
        event.preventDefault();
        els.input.focus();
        return;
      }
      if (event.key === 'Escape') {
        if (els.settingsModal.classList.contains('open') || els.renameModal.classList.contains('open')) {
          closeAllModals();
          return;
        }
        if (document.querySelector('.menu.open')) {
          closeMenus();
          return;
        }
        if (state.generating) {
          stopGenerating();
          return;
        }
        if (els.app.classList.contains('sidebar-open')) {
          closeSidebarOnMobile();
        }
      }
    });

    // Responsive: keep the sidebar state sensible when the viewport changes
    window.matchMedia('(max-width: 820px)').addEventListener('change', () => {
      els.app.classList.remove('sidebar-open');
      els.app.classList.remove('sidebar-collapsed');
    });
  }

  /* ---------- Start-up ---------- */

  function init() {
    loadState();
    mountAvatars();
    setupSpeechRecognition();
    renderSuggestions();
    bindEvents();

    if (state.chats.length && !state.activeId) {
      state.activeId = state.chats[0].id;
    }
    if (!state.chats.length) {
      state.activeId = null;
    }

    // Any chat that was saved mid-stream is finished now.
    state.chats.forEach((chat) => {
      chat.messages.forEach((m) => {
        if (m.streaming) {
          m.streaming = false;
          m.stopped = true;
        }
      });
    });

    if (isMobile()) els.app.classList.remove('sidebar-collapsed');
    renderAll();
    saveState();
    autoGrow();
    els.input.focus({ preventScroll: true });
  }

  init();
})();
