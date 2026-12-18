/**
 * Zylos Web Console - Frontend Application with WebSocket
 */

class ZylosConsole {
  constructor(timezone, user) {
    this.messagesContainer = document.getElementById('messages');
    this.messageForm = document.getElementById('message-form');
    this.messageInput = document.getElementById('message-input');
    this.sendButton = document.getElementById('send-button');
    this.attachButton = document.getElementById('attach-button');
    this.fileInput = document.getElementById('file-input');
    this.attachmentTray = document.getElementById('attachment-tray');
    this.scrollBottomButton = document.getElementById('scroll-bottom-button');
    this.statusDot = document.querySelector('.status-dot');
    this.statusText = document.querySelector('.status-text');
    this.modelInfoValue = document.querySelector('.model-info-value');
    this.modelDialog = document.getElementById('model-dialog');
    this.conversationModelConfig = null;

    this.lastMessageId = 0;
    this.ws = null;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 10;
    this.pendingMessages = new Map(); // Track messages being sent
    this.pendingAttachments = [];
    this.maxAttachments = 20;
    this.timezone = timezone || null;
    this.user = user || null;
    this.awaitingResponses = this.restoreAwaitingResponses();
    this.agentState = 'unknown';
    this.lastStatus = null;
    this.currentConversation = null;
    this.currentProject = null;
    this.projects = [];
    this.projectList = document.getElementById('project-list');
    this.newProjectButton = document.getElementById('new-project-btn');
    this.sidebar = document.getElementById('sidebar');
    this.sidebarToggle = document.getElementById('sidebar-toggle');
    this.sidebarScrim = document.getElementById('sidebar-scrim');

    window.addEventListener('zylos:locale-change', () => {
      if (this.lastStatus) this.updateStatusDisplay(this.lastStatus);
      if (this.availableModels) this.renderEffortOptions();
    });

    // Detect base path for API/WS calls (handles /console/ proxy)
    this.basePath = this.detectBasePath();

    this.initMarkdown();
    this.init();
  }

  detectBasePath() {
    const path = window.location.pathname;
    if (path.startsWith('/console')) {
      return '/console';
    }
    return '';
  }

  usesMobileNavigation() {
    return window.matchMedia('(max-width: 900px)').matches;
  }

  setSidebarOpen(open) {
    const active = Boolean(open && this.usesMobileNavigation());
    document.body.classList.toggle('sidebar-open', active);
    this.sidebarToggle?.setAttribute('aria-expanded', String(active));
  }

  closeSidebar() {
    this.setSidebarOpen(false);
  }

  thinkingStorageKey() {
    return `zylos.awaiting-responses.${this.user?.id || 'anonymous'}`;
  }

  restoreAwaitingResponses() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.thinkingStorageKey()) || '[]');
      return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []);
    } catch {
      return new Set();
    }
  }

  persistAwaitingResponses() {
    try {
      sessionStorage.setItem(this.thinkingStorageKey(), JSON.stringify([...this.awaitingResponses]));
    } catch {
      // The indicator still works for this page when browser storage is unavailable.
    }
  }

  draftStorageKey() {
    return `zylos.conversation-drafts.${this.user?.id || 'anonymous'}`;
  }

  readDrafts() {
    try {
      const drafts = JSON.parse(sessionStorage.getItem(this.draftStorageKey()) || '{}');
      return drafts && typeof drafts === 'object' && !Array.isArray(drafts) ? drafts : {};
    } catch {
      return {};
    }
  }

  writeDrafts(drafts) {
    try {
      sessionStorage.setItem(this.draftStorageKey(), JSON.stringify(drafts));
    } catch {
      // Drafts still remain available until the current page is closed.
    }
  }

  draftId(projectId = this.currentProject?.id, conversationId = this.currentConversation?.id) {
    return projectId && conversationId ? `${projectId}:${conversationId}` : null;
  }

  saveCurrentDraft() {
    const id = this.draftId();
    if (!id) return;
    const drafts = this.readDrafts();
    const content = this.messageInput.value;
    if (content) drafts[id] = content;
    else delete drafts[id];
    this.writeDrafts(drafts);
  }

  restoreCurrentDraft() {
    const id = this.draftId();
    const drafts = this.readDrafts();
    this.messageInput.value = id ? (typeof drafts[id] === 'string' ? drafts[id] : '') : '';
    this.autoResize();
  }

  clearConversationDraft(projectId = this.currentProject?.id, conversationId = this.currentConversation?.id) {
    const id = this.draftId(projectId, conversationId);
    if (!id) return;
    const drafts = this.readDrafts();
    delete drafts[id];
    this.writeDrafts(drafts);
  }

  clearProjectDrafts(projectId) {
    if (!projectId) return;
    const drafts = this.readDrafts();
    const prefix = `${projectId}:`;
    Object.keys(drafts).forEach((id) => {
      if (id.startsWith(prefix)) delete drafts[id];
    });
    this.writeDrafts(drafts);
  }

  getWebSocketUrl() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    // WebSocket needs trailing slash for proxy path matching
    const wsPath = this.basePath ? `${this.basePath}/` : '/';
    return `${protocol}//${host}${wsPath}`;
  }

  init() {
    // Event listeners
    this.messageForm.addEventListener('submit', (e) => this.handleSubmit(e));
    this.messageInput.addEventListener('keydown', (e) => this.handleKeydown(e));
    this.messageInput.addEventListener('input', () => {
      this.saveCurrentDraft();
      this.autoResize();
    });
    this.attachButton.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', (e) => {
      this.addFiles(Array.from(e.target.files || []));
      this.fileInput.value = '';
    });
    this.messagesContainer.addEventListener('dragover', (e) => this.handleDragOver(e));
    this.messagesContainer.addEventListener('dragleave', () => this.messagesContainer.classList.remove('drag-over'));
    this.messagesContainer.addEventListener('drop', (e) => this.handleDrop(e));
    this.messagesContainer.addEventListener('scroll', () => this.updateScrollBottomButton(), { passive: true });
    this.scrollBottomButton?.addEventListener('click', () => this.scrollToBottom(true));
    document.addEventListener('paste', (e) => this.handlePaste(e));
    this.newProjectButton.addEventListener('click', () => this.createProject());
    document.getElementById('model-info').addEventListener('click', () => this.openModelDialog());
    this.modelDialog.addEventListener('toggle', () => document.getElementById('model-info').setAttribute('aria-expanded', String(this.modelDialog.matches(':popover-open'))));
    window.addEventListener('resize', () => this.positionModelPopover());
    window.addEventListener('scroll', () => this.positionModelPopover(), true);
    document.getElementById('conversation-model').addEventListener('change', () => this.renderEffortOptions());
    document.getElementById('model-cancel').addEventListener('click', () => this.modelDialog.hidePopover());
    document.getElementById('model-inherit').addEventListener('click', () => this.saveModelConfig(true));
    document.getElementById('model-form').addEventListener('submit', (event) => { event.preventDefault(); this.saveModelConfig(false); });
    this.sidebarToggle?.addEventListener('click', () => {
      this.setSidebarOpen(!document.body.classList.contains('sidebar-open'));
    });
    this.sidebarScrim?.addEventListener('click', () => this.closeSidebar());
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.closeSidebar();
    });
    window.addEventListener('resize', () => {
      if (!this.usesMobileNavigation()) this.closeSidebar();
    });
    document.getElementById('current-user').textContent = this.user?.username || '';

    // Load initial conversations via HTTP (for history)
    this.loadProjectList();
    this.connectWebSocket();
  }

  async loadProjectList() {
    try {
      const response = await fetch(`${this.basePath}/api/projects`);
      const projects = await response.json();
      if (projects.length === 0) {
        this.projects = [];
        this.currentProject = null;
        this.currentConversation = null;
        this.renderProjectList([]);
        this.messagesContainer.textContent = '';
        this.messageInput.disabled = true;
        this.sendButton.disabled = true;
        this.attachButton.disabled = true;
        this.showEmptyState();
        return;
      }
      this.projects = projects;
      this.messageInput.disabled = false;
      this.sendButton.disabled = false;
      this.attachButton.disabled = false;
      if (!this.currentProject) this.currentProject = projects[0];
      this.renderProjectList(projects);
      await this.loadConversationList();
    } catch (err) { console.error('Failed to load projects:', err); }
  }

  renderProjectList(projects) {
    this.projects = projects;
    this.projectList.textContent = '';
    projects.forEach((project) => {
      const group = document.createElement('section');
      const isActive = this.currentProject?.id === project.id;
      group.className = `project-group${isActive ? ' active' : ''}`;
      const row = document.createElement('div');
      row.className = 'project-row';
      const button = document.createElement('button');
      button.className = 'project-item';
      button.textContent = project.title;
      button.title = project.title;
      button.addEventListener('click', async () => {
        if (this.currentProject?.id === project.id) {
          this.closeSidebar();
          return;
        }
        this.saveCurrentDraft();
        this.currentProject = project;
        this.currentConversation = null;
        this.renderProjectList(projects);
        await this.loadConversationList();
        this.closeSidebar();
      });
      const add = document.createElement('button');
      add.className = 'project-action project-add'; add.textContent = '+'; add.title = t('newConversationIn', { project: project.title });
      add.addEventListener('click', async (event) => {
        event.stopPropagation();
        if (this.currentProject?.id !== project.id) {
          this.saveCurrentDraft();
          this.currentProject = project;
          this.currentConversation = null;
          this.renderProjectList(projects);
        }
        await this.createConversation();
      });
      const edit = document.createElement('button');
      edit.className = 'project-action'; edit.textContent = '✎'; edit.title = t('renameProject');
      edit.addEventListener('click', (event) => { event.stopPropagation(); this.renameProject(project, projects); });
      const remove = document.createElement('button');
      remove.className = 'project-action delete'; remove.textContent = '×'; remove.title = t('deleteProject', { project: project.title });
      remove.addEventListener('click', (event) => { event.stopPropagation(); this.deleteProject(project); });
      row.append(button, add, edit, remove);
      const conversations = document.createElement('div');
      conversations.className = 'project-conversation-list';
      conversations.dataset.projectId = project.id;
      group.append(row, conversations);
      this.projectList.appendChild(group);
    });
  }

  async createProject(defaultTitle = null) {
    const title = defaultTitle || window.prompt(t('projectName'), t('newProjectName'));
    if (title === null) return;
    try {
      this.saveCurrentDraft();
      const response = await fetch(`${this.basePath}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
      const project = await response.json();
      if (!response.ok) throw new Error(project.error || 'Failed to create project');
      this.currentProject = project;
      await this.loadProjectList();
      this.closeSidebar();
    } catch (err) { window.alert(err.message); }
  }

  async renameProject(project, projects) {
    const title = window.prompt(t('projectName'), project.title);
    if (title === null) return;
    try {
      const response = await fetch(`${this.basePath}/api/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not rename project');
      if (this.currentProject?.id === project.id) this.currentProject = result;
      const updatedProjects = projects.map((item) => item.id === result.id ? { ...item, ...result } : item);
      this.renderProjectList(updatedProjects);
      if (this.currentProject?.id === result.id) {
        this.renderConversationList(await (await fetch(`${this.basePath}/api/conversation-list?project_id=${encodeURIComponent(result.id)}`)).json());
      }
    } catch (err) { window.alert(err.message); }
  }

  async deleteProject(project) {
    if (!window.confirm(t('deleteProjectConfirm', { project: project.title }))) return;
    try {
      const response = await fetch(`${this.basePath}/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not delete project');
      this.clearProjectDrafts(project.id);
      if (this.currentProject?.id === project.id) {
        this.currentProject = null;
        this.currentConversation = null;
        this.lastMessageId = 0;
        this.clearThinkingIndicator();
        this.messagesContainer.textContent = '';
      }
      await this.loadProjectList();
    } catch (err) { window.alert(err.message); }
  }

  connectWebSocket() {
    const wsUrl = this.getWebSocketUrl();
    console.log('Connecting to WebSocket:', wsUrl);

    try {
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        console.log('WebSocket connected');
        this.reconnectAttempts = 0;
        this.updateConnectionStatus(true);
        this.selectWebSocketConversation();
      };

      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          this.handleWebSocketMessage(msg);
        } catch (err) {
          console.error('Failed to parse WebSocket message:', err);
        }
      };

      this.ws.onclose = (event) => {
        console.log('WebSocket disconnected');
        this.updateConnectionStatus(false);
        if (event.code === 4001) {
          window.location.reload();
          return;
        }
        this.scheduleReconnect();
      };

      this.ws.onerror = (err) => {
        console.error('WebSocket error:', err);
        this.updateConnectionStatus(false);
      };
    } catch (err) {
      console.error('Failed to create WebSocket:', err);
      this.scheduleReconnect();
    }
  }

  async loadConversationList() {
    try {
      if (!this.currentProject) return;
      const response = await fetch(`${this.basePath}/api/conversation-list?project_id=${encodeURIComponent(this.currentProject.id)}`);
      let conversations = await response.json();
      if (conversations.length === 0) {
        await this.createConversation();
        return;
      }
      this.renderConversationList(conversations);
      await this.selectConversation(conversations[0]);
    } catch (err) { console.error('Failed to load conversations:', err); }
  }

  renderConversationList(conversations) {
    const list = this.projectList.querySelector(`.project-conversation-list[data-project-id="${this.currentProject?.id}"]`);
    if (!list) return;
    list.textContent = '';
    conversations.forEach((conversation) => {
      const row = document.createElement('div');
      row.className = `conversation-row${this.currentConversation?.id === conversation.id ? ' active' : ''}`;
      const button = document.createElement('button');
      button.className = 'conversation-item';
      button.textContent = conversation.title;
      button.title = conversation.title;
      button.addEventListener('click', async () => {
        await this.selectConversation(conversation);
        this.closeSidebar();
      });
      const edit = document.createElement('button');
      edit.className = 'conversation-action'; edit.textContent = '✎'; edit.title = t('renameConversation');
      edit.addEventListener('click', (event) => { event.stopPropagation(); this.renameConversation(conversation); });
      const remove = document.createElement('button');
      remove.className = 'conversation-action delete'; remove.textContent = '×'; remove.title = t('deleteConversation');
      remove.addEventListener('click', (event) => { event.stopPropagation(); this.deleteConversation(conversation); });
      row.append(button, edit, remove);
      list.appendChild(row);
    });
  }

  async createConversation() {
    try {
      const response = await fetch(`${this.basePath}/api/conversations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: t('newConversation'), projectId: this.currentProject.id }) });
      const conversation = await response.json();
      if (!response.ok) throw new Error(conversation.error || 'Failed to create conversation');
      const listResponse = await fetch(`${this.basePath}/api/conversation-list?project_id=${encodeURIComponent(this.currentProject.id)}`);
      const conversations = await listResponse.json();
      this.renderConversationList(conversations);
      await this.selectConversation(conversation);
    } catch (err) { console.error(err); }
  }

  async selectConversation(conversation) {
    if (this.currentConversation?.id === conversation.id) return;
    this.saveCurrentDraft();
    this.currentConversation = conversation;
    this.loadModelConfig();
    this.lastMessageId = 0;
    this.hideThinkingIndicator();
    this.messagesContainer.textContent = '';
    this.renderConversationList(await (await fetch(`${this.basePath}/api/conversation-list?project_id=${encodeURIComponent(this.currentProject.id)}`)).json());
    this.selectWebSocketConversation();
    this.restoreCurrentDraft();
    await this.loadConversations();
  }

  async renameConversation(conversation) {
    const title = window.prompt(t('conversationName'), conversation.title);
    if (title === null) return;
    try {
      const response = await fetch(`${this.basePath}/api/conversations/${encodeURIComponent(conversation.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, projectId: this.currentProject.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not rename conversation');
      if (this.currentConversation?.id === conversation.id) this.currentConversation = result;
      this.renderConversationList(await (await fetch(`${this.basePath}/api/conversation-list?project_id=${encodeURIComponent(this.currentProject.id)}`)).json());
    } catch (err) { window.alert(err.message); }
  }

  async deleteConversation(conversation) {
    if (!window.confirm(t('deleteConversationConfirm', { conversation: conversation.title }))) return;
    try {
      const response = await fetch(`${this.basePath}/api/conversations/${encodeURIComponent(conversation.id)}?project_id=${encodeURIComponent(this.currentProject.id)}`, { method: 'DELETE' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not delete conversation');
      this.clearConversationDraft(this.currentProject?.id, conversation.id);
      const listResponse = await fetch(`${this.basePath}/api/conversation-list?project_id=${encodeURIComponent(this.currentProject.id)}`);
      const conversations = await listResponse.json();
      this.currentConversation = null;
      this.lastMessageId = 0;
      this.messagesContainer.textContent = '';
      if (conversations.length === 0) await this.createConversation();
      else { this.renderConversationList(conversations); await this.selectConversation(conversations[0]); }
    } catch (err) { window.alert(err.message); }
  }

  selectWebSocketConversation() {
    if (this.ws?.readyState === WebSocket.OPEN && this.currentConversation) this.ws.send(JSON.stringify({ type: 'select_conversation', projectId: this.currentProject.id, conversationId: this.currentConversation.id }));
  }

  scheduleReconnect() {
    if (this.reconnectAttempts < this.maxReconnectAttempts) {
      this.reconnectAttempts++;
      const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 30000);
      console.log(`Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
      setTimeout(() => this.connectWebSocket(), delay);
    } else {
      console.error('Max reconnect attempts reached, falling back to polling');
      this.startPolling();
    }
  }

  startPolling() {
    // Fallback to HTTP polling if WebSocket fails
    this.pollInterval = setInterval(() => this.pollMessages(), 2000);
    this.statusInterval = setInterval(() => this.updateStatusViaHttp(), 5000);
  }

  handleWebSocketMessage(msg) {
    switch (msg.type) {
      case 'status':
        this.updateStatusDisplay(msg.data);
        break;

      case 'messages':
        if (Array.isArray(msg.data)) {
          this.clearEmptyState();
          msg.data.forEach((m) => this.addMessage(m, true));
          if (msg.data.length > 0) {
            this.lastMessageId = Math.max(...msg.data.map((m) => m.id));
          }
        }
        break;

      case 'sent':
        // Message send confirmation
        if (msg.success) {
          // Message was sent successfully, it will appear via 'messages' event
        } else {
          console.error('Failed to send message:', msg.error);
          // Mark the specific message as error if tempId is provided
          if (msg.tempId) {
            const pending = this.pendingMessages.get(msg.tempId);
            this.markMessageError(msg.tempId, pending?.message, pending?.projectId, pending?.conversationId);
          }
        }
        break;
    }
  }

  updateConnectionStatus(connected) {
    if (!connected) {
      this.statusDot.className = 'status-dot offline';
      this.statusText.textContent = t('disconnected');
    }
  }

  updateStatusDisplay(status) {
    this.lastStatus = status;
    this.statusDot.className = 'status-dot';
    this.agentState = status.state || 'unknown';
    this.renderModelInfo();

    this.statusText.title = status.restricted && !status.ready ? t('restrictedSetupRequired') : '';
    switch (status.state) {
      case 'unavailable':
        this.statusDot.classList.add('busy');
        this.statusText.textContent = status.restricted ? t('restrictedNotReady') : t('unavailable');
        break;
      case 'busy':
        this.statusDot.classList.add('busy');
        this.statusText.textContent = t('busy');
        break;
      case 'idle':
        this.statusDot.classList.add('online');
        this.statusText.textContent = t('ready');
        break;
      case 'offline':
      case 'stopped':
        this.statusDot.classList.add('offline');
        this.statusText.textContent = t('offline');
        break;
      default:
        this.statusText.textContent = t('unknownStatus');
    }
  }

  renderModelInfo() {
    const global = this.lastStatus?.modelInfo || {};
    const configured = this.conversationModelConfig?.desired;
    const model = configured?.mode === 'override' ? configured.model : global.model;
    const effort = configured?.mode === 'override' ? configured.effort : global.reasoningEffort;
    this.modelInfoValue.textContent = this.lastStatus?.restricted ? (global.model || t('modelNotConfigured'))
      : model ? `${model} · ${['low', 'medium', 'high'].includes(effort) ? t(`reasoning_${effort}`) : (effort || t('defaultReasoning'))}` : t('unavailable');
    document.getElementById('model-info').disabled = !this.currentConversation || this.lastStatus?.restricted;
  }

  async loadModelConfig() {
    this.conversationModelConfig = null;
    this.renderModelInfo();
    if (!this.currentConversation || this.lastStatus?.restricted) return;
    const conversationId = this.currentConversation.id;
    try {
      const response = await fetch(`${this.basePath}/api/conversations/${encodeURIComponent(conversationId)}/model?project_id=${encodeURIComponent(this.currentProject.id)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (this.currentConversation?.id === conversationId) { this.conversationModelConfig = data; this.renderModelInfo(); }
    } catch (error) { console.error('Failed to load model settings:', error); }
  }

  renderEffortOptions(preferred = null) {
    const model = this.availableModels.find(item => item.id === document.getElementById('conversation-model').value);
    const select = document.getElementById('conversation-effort');
    const previous = preferred || select.value;
    select.textContent = '';
    const efforts = ['low', 'medium', 'high'].filter(effort => model?.efforts.includes(effort));
    for (const effort of efforts) {
      const option = document.createElement('option');
      option.value = effort;
      option.textContent = t(`reasoning_${effort}`);
      select.appendChild(option);
    }
    select.value = efforts.includes(previous) ? previous : (efforts.includes('medium') ? 'medium' : (efforts[0] || ''));
  }

  positionModelPopover() {
    if (!this.modelDialog.matches(':popover-open')) return;
    const button = document.getElementById('model-info').getBoundingClientRect();
    const width = this.modelDialog.offsetWidth;
    const left = Math.max(12, Math.min(button.right - width, window.innerWidth - width - 12));
    this.modelDialog.style.left = `${left}px`;
    this.modelDialog.style.top = `${button.bottom + 12}px`;
    this.modelDialog.style.setProperty('--popover-arrow-left', `${Math.max(16, Math.min(width - 16, button.left + button.width / 2 - left))}px`);
  }

  async openModelDialog() {
    if (!this.currentConversation || this.lastStatus?.restricted) return;
    if (this.modelDialog.matches(':popover-open')) { this.modelDialog.hidePopover(); return; }
    const errorElement = document.getElementById('model-error');
    errorElement.textContent = '';
    const select = document.getElementById('conversation-model');
    select.textContent = '';
    try {
      const response = await fetch(`${this.basePath}/api/models`);
      const models = await response.json();
      if (!response.ok || !Array.isArray(models)) throw new Error(models.error || 'Could not load models');
      this.availableModels = models;
      for (const model of models) {
        const option = document.createElement('option');
        option.value = model.id;
        option.textContent = model.name;
        select.appendChild(option);
      }
      const global = this.lastStatus?.modelInfo || {};
      const configured = this.conversationModelConfig?.desired;
      const preferredModel = configured?.mode === 'override' ? configured.model : global.model;
      if (models.some(item => item.id === preferredModel)) select.value = preferredModel;
      this.renderEffortOptions(configured?.mode === 'override' ? configured.effort : global.reasoningEffort);
      if (!models.length) errorElement.textContent = t('modelsUnavailable');
    } catch (error) { errorElement.textContent = error.message; }
    this.modelDialog.showPopover();
    this.positionModelPopover();
  }

  async saveModelConfig(inherit) {
    const conversation = this.currentConversation;
    if (!conversation) return;
    const payload = { projectId: this.currentProject.id, inherit };
    if (!inherit) {
      payload.model = document.getElementById('conversation-model').value.trim();
      payload.effort = document.getElementById('conversation-effort').value;
    }
    const errorElement = document.getElementById('model-error');
    errorElement.textContent = '';
    try {
      const response = await fetch(`${this.basePath}/api/conversations/${encodeURIComponent(conversation.id)}/model`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to save model settings');
      if (this.currentConversation?.id === conversation.id) {
        this.conversationModelConfig = data;
        this.renderModelInfo();
      }
      this.modelDialog.hidePopover();
    } catch (error) { errorElement.textContent = error.message; }
  }

  async loadConversations() {
    if (!this.currentConversation) return;
    try {
      const response = await fetch(`${this.basePath}/api/conversations?project_id=${encodeURIComponent(this.currentProject.id)}&conversation_id=${encodeURIComponent(this.currentConversation.id)}&limit=100`);
      const conversations = await response.json();

      if (conversations.length === 0) {
        this.showEmptyState();
        return;
      }

      this.clearEmptyState();
      conversations.forEach((msg) => this.addMessage(msg, false));

      if (conversations.length > 0) {
        this.lastMessageId = Math.max(...conversations.map((m) => m.id));
      }

      this.restoreThinkingIndicator(conversations);

      this.scrollToBottom();
    } catch (err) {
      console.error('Failed to load conversations:', err);
    }
  }

  // HTTP fallback methods
  async pollMessages() {
    if (!this.currentConversation) return;
    try {
      const response = await fetch(`${this.basePath}/api/poll?project_id=${encodeURIComponent(this.currentProject.id)}&conversation_id=${encodeURIComponent(this.currentConversation.id)}&since_id=${this.lastMessageId}`);
      const messages = await response.json();

      if (messages.length > 0) {
        this.clearEmptyState();
        messages.forEach((msg) => this.addMessage(msg, true));
        this.lastMessageId = Math.max(...messages.map((m) => m.id));
      }
    } catch (err) {
      console.error('Failed to poll messages:', err);
    }
  }

  async updateStatusViaHttp() {
    try {
      const response = await fetch(`${this.basePath}/api/status`);
      const status = await response.json();
      this.updateStatusDisplay(status);
    } catch (err) {
      this.statusDot.className = 'status-dot offline';
      this.statusText.textContent = t('connectionError');
    }
  }

  async handleSubmit(e) {
    e.preventDefault();

    const message = this.messageInput.value.trim();
    const readyAttachments = this.pendingAttachments.filter((item) => item.status === 'ready');
    const uploading = this.pendingAttachments.some((item) => item.status === 'uploading');
    if (!this.currentProject || !this.currentConversation) return;
    if (!message && readyAttachments.length === 0) return;
    if (uploading) return;

    const projectId = this.currentProject.id;
    const conversationId = this.currentConversation.id;

    // A submitted message is no longer a draft. It is restored if sending fails.
    this.clearConversationDraft(projectId, conversationId);

    // Disable input while sending
    this.sendButton.disabled = true;
    this.attachButton.disabled = true;
    this.messageInput.value = '';
    this.autoResize();

    // Add temporary message
    const tempId = `temp-${Date.now()}`;
    const tempAttachments = readyAttachments.map((item) => ({
      kind: item.kind,
      name: item.name,
      size_label: this.formatBytes(item.size),
      url: item.previewUrl || null
    }));
    this.addTempMessage(message, tempId, tempAttachments);
    this.pendingMessages.set(tempId, { message, projectId, conversationId });
    this.showThinkingIndicator();
    this.pendingAttachments = this.pendingAttachments.filter((item) => item.status !== 'ready');
    this.updateAttachmentTray();
    const attachmentIds = readyAttachments.map((item) => item.id);

    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Send via WebSocket
        // Note: Don't mark as sent immediately - wait for server confirmation
        // or for message to appear via polling
        const payload = { type: 'send', content: message, tempId, projectId, conversationId };
        if (attachmentIds.length > 0) payload.attachments = attachmentIds;
        this.ws.send(JSON.stringify(payload));
      } else {
        // Fallback to HTTP
        const body = { message, projectId, conversationId };
        if (attachmentIds.length > 0) body.attachments = attachmentIds;
        const response = await fetch(`${this.basePath}/api/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        const result = await response.json();

        if (result.success) {
          this.markMessageSent(tempId);
        } else {
          console.error('Failed to send:', result.error);
          this.markMessageError(tempId, message, projectId, conversationId);
        }
      }
    } catch (err) {
      console.error('Failed to send message:', err);
      this.markMessageError(tempId, message, projectId, conversationId);
    } finally {
      this.sendButton.disabled = false;
      this.attachButton.disabled = false;
      this.messageInput.focus();
    }
  }

  handleDragOver(e) {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    this.messagesContainer.classList.add('drag-over');
  }

  handleDrop(e) {
    if (!e.dataTransfer || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    this.messagesContainer.classList.remove('drag-over');
    this.addFiles(Array.from(e.dataTransfer.files));
  }

  handlePaste(e) {
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length === 0) return;
    e.preventDefault();
    this.addFiles(files);
  }

  addFiles(files) {
    const slots = this.maxAttachments - this.pendingAttachments.length;
    files.slice(0, Math.max(0, slots)).forEach((file) => this.queueUpload(file));
  }

  queueUpload(file) {
    const localId = `att-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const item = {
      localId,
      file,
      name: file.name || 'attachment',
      size: file.size,
      kind: file.type.startsWith('image/') ? 'image' : 'file',
      status: 'uploading',
      progress: 0,
      previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null
    };
    this.pendingAttachments.push(item);
    this.updateAttachmentTray();
    this.uploadAttachment(item);
  }

  uploadAttachment(item) {
    const form = new FormData();
    form.append('file', item.file, item.name);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${this.basePath}/api/upload`);
    xhr.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      item.progress = Math.round((event.loaded / event.total) * 100);
      this.updateAttachmentTray();
    });
    xhr.addEventListener('load', () => {
      let result = {};
      try {
        result = JSON.parse(xhr.responseText || '{}');
      } catch {
        // Keep generic error below.
      }
      if (xhr.status >= 200 && xhr.status < 300 && result.id) {
        item.status = 'ready';
        item.progress = 100;
        item.id = result.id;
        item.name = result.name || item.name;
        item.kind = result.kind || item.kind;
        item.size = result.size ?? item.size;
      } else {
        item.status = 'error';
        item.error = result.message || result.error || 'Upload failed';
      }
      this.updateAttachmentTray();
    });
    xhr.addEventListener('error', () => {
      item.status = 'error';
      item.error = 'Upload failed';
      this.updateAttachmentTray();
    });
    xhr.send(form);
  }

  removeAttachment(localId) {
    const item = this.pendingAttachments.find((candidate) => candidate.localId === localId);
    if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
    this.pendingAttachments = this.pendingAttachments.filter((candidate) => candidate.localId !== localId);
    this.updateAttachmentTray();
  }

  updateAttachmentTray() {
    this.attachmentTray.textContent = '';
    if (this.pendingAttachments.length === 0) {
      this.attachmentTray.hidden = true;
      return;
    }
    this.attachmentTray.hidden = false;

    this.pendingAttachments.forEach((item) => {
      const chip = document.createElement('div');
      chip.className = `attachment-preview ${item.status}`;
      if (item.previewUrl) {
        const img = document.createElement('img');
        img.src = item.previewUrl;
        img.alt = '';
        chip.appendChild(img);
      }

      const details = document.createElement('div');
      details.className = 'attachment-details';
      const name = document.createElement('span');
      name.className = 'attachment-name';
      name.textContent = item.name;
      const status = document.createElement('span');
      status.className = 'attachment-status';
      status.textContent = item.status === 'uploading'
        ? `Uploading ${item.progress}%`
        : item.status === 'error' ? item.error : this.formatBytes(item.size);
      details.appendChild(name);
      details.appendChild(status);
      chip.appendChild(details);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'attachment-remove';
      remove.textContent = 'x';
      remove.setAttribute('aria-label', `Remove ${item.name}`);
      remove.addEventListener('click', () => this.removeAttachment(item.localId));
      chip.appendChild(remove);
      this.attachmentTray.appendChild(chip);
    });
  }

  handleKeydown(e) {
    // Send on Enter (without Shift)
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.messageForm.dispatchEvent(new Event('submit'));
    }
  }

  autoResize() {
    this.messageInput.style.height = 'auto';
    this.messageInput.style.height =
      Math.min(this.messageInput.scrollHeight, 150) + 'px';
  }

  addMessage(msg, scroll = true) {
    this.clearEmptyState();

    // A response from Zylos completes the visible waiting state.
    if (msg.direction !== 'in') this.clearThinkingIndicator(this.currentConversation?.id);

    // Check if message already exists (by id)
    if (this.messagesContainer.querySelector(`[data-id="${msg.id}"]`)) {
      return; // Skip duplicate
    }

    // For incoming user messages, remove matching temp message
    if (msg.direction === 'in') {
      const tempMessages = this.messagesContainer.querySelectorAll('[data-temp-id]');
      for (const temp of tempMessages) {
        if (temp.dataset.rawContent === msg.content) {
          temp.remove();
          break;
        }
      }
      if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        const temp = this.messagesContainer.querySelector('.message.user.sending[data-has-attachments="true"]');
        if (temp) temp.remove();
      }
    }

    const div = document.createElement('div');
    div.className = `message ${msg.direction === 'in' ? 'user' : 'claude'}`;
    div.dataset.id = msg.id;

    const content = this.renderMessageContent(msg);

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = this.formatTime(msg.timestamp);

    div.appendChild(content);
    div.appendChild(meta);
    this.messagesContainer.appendChild(div);

    // The server echoes the user's message after the temporary message is
    // replaced. Keep the waiting marker beneath that confirmed message.
    if (msg.direction === 'in' && this.awaitingResponses.has(this.currentConversation?.id)) {
      const indicator = this.messagesContainer.querySelector('.thinking-indicator');
      if (indicator) this.messagesContainer.appendChild(indicator);
    }

    if (scroll) {
      this.scrollToBottom();
    }
  }

  addTempMessage(content, tempId, attachments = []) {
    this.clearEmptyState();

    const div = document.createElement('div');
    div.className = 'message user sending';
    div.dataset.tempId = tempId;
    div.dataset.rawContent = content;
    div.dataset.hasAttachments = attachments.length > 0 ? 'true' : 'false';

    const contentDiv = this.renderMessageContent({
      direction: 'in',
      content,
      attachments
    });

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = t('sending');

    div.appendChild(contentDiv);
    div.appendChild(meta);
    this.messagesContainer.appendChild(div);

    this.scrollToBottom();
  }

  markMessageSent(tempId) {
    const msg = this.messagesContainer.querySelector(
      `[data-temp-id="${tempId}"]`
    );
    if (msg) {
      msg.classList.remove('sending');
      const meta = msg.querySelector('.meta');
      if (meta) meta.textContent = this.formatTime(new Date().toISOString());
    }
    this.pendingMessages.delete(tempId);
  }

  markMessageError(tempId, draftContent = '', projectId = this.currentProject?.id, conversationId = this.currentConversation?.id) {
    const msg = this.messagesContainer.querySelector(
      `[data-temp-id="${tempId}"]`
    );
    if (msg) {
      msg.classList.remove('sending');
      msg.classList.add('error');
      const meta = msg.querySelector('.meta');
      if (meta) meta.textContent = t('failedToSend');
    }
    this.pendingMessages.delete(tempId);
    this.clearThinkingIndicator(this.currentConversation?.id);
    if (draftContent) {
      const id = this.draftId(projectId, conversationId);
      const drafts = this.readDrafts();
      if (id) drafts[id] = draftContent;
      this.writeDrafts(drafts);
      if (this.currentProject?.id === projectId && this.currentConversation?.id === conversationId && !this.messageInput.value) {
        this.restoreCurrentDraft();
      }
    }
  }

  showThinkingIndicator(conversationId = this.currentConversation?.id) {
    if (!conversationId) return;
    this.awaitingResponses.add(conversationId);
    this.persistAwaitingResponses();
    if (conversationId !== this.currentConversation?.id) return;
    let indicator = this.messagesContainer.querySelector('.thinking-indicator');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.className = 'thinking-indicator';
      indicator.setAttribute('role', 'status');
      indicator.setAttribute('aria-live', 'polite');

      const label = document.createElement('span');
      label.textContent = t('thinking');
      const dots = document.createElement('span');
      dots.className = 'thinking-dots';
      dots.setAttribute('aria-hidden', 'true');
      dots.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
      indicator.append(label, dots);
      this.messagesContainer.appendChild(indicator);
    }
    this.scrollToBottom();
  }

  hideThinkingIndicator() {
    this.messagesContainer.querySelector('.thinking-indicator')?.remove();
  }

  clearThinkingIndicator(conversationId = this.currentConversation?.id) {
    if (conversationId) this.awaitingResponses.delete(conversationId);
    else this.awaitingResponses.clear();
    this.persistAwaitingResponses();
    if (!this.awaitingResponses.has(this.currentConversation?.id)) this.hideThinkingIndicator();
  }

  restoreThinkingIndicator(messages = []) {
    const conversationId = this.currentConversation?.id;
    if (!conversationId) return;
    const latest = messages.at(-1);
    if (this.awaitingResponses.has(conversationId) || (this.agentState === 'busy' && latest?.direction === 'in')) {
      this.showThinkingIndicator(conversationId);
    } else {
      this.hideThinkingIndicator();
    }
  }

  showEmptyState() {
    if (this.messagesContainer.querySelector('.empty-state')) return;

    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <div class="empty-avatar"><img src="logo.png" alt="Zylos"></div>
      <h2>Welcome to Zylos</h2>
      <p>Start a conversation</p>
    `;
    this.messagesContainer.appendChild(empty);
  }

  clearEmptyState() {
    const empty = this.messagesContainer.querySelector('.empty-state');
    if (empty) empty.remove();
  }

  updateScrollBottomButton() {
    if (!this.scrollBottomButton || !this.messagesContainer) return;
    const distance = this.messagesContainer.scrollHeight - this.messagesContainer.clientHeight - this.messagesContainer.scrollTop;
    this.scrollBottomButton.hidden = distance < 96;
  }

  scrollToBottom(smooth = false) {
    this.messagesContainer.scrollTo({ top: this.messagesContainer.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    if (!smooth) {
      this.updateScrollBottomButton();
    } else {
      window.setTimeout(() => this.updateScrollBottomButton(), 220);
    }
  }

  formatTime(timestamp) {
    const ts = timestamp.endsWith('Z') ? timestamp : timestamp + 'Z';
    const date = new Date(ts);
    const opts = { hour: '2-digit', minute: '2-digit' };
    if (this.timezone) opts.timeZone = this.timezone;
    return date.toLocaleTimeString([], opts);
  }

  resolveHref(href) {
    if (!href || !href.startsWith('/')) return href;
    return `${this.basePath}${href}`;
  }

  formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '?B';
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }

  initMarkdown() {
    if (typeof window.markdownit === 'function') {
      this.md = window.markdownit({ html: false, linkify: true });
      const defaultRender = this.md.renderer.rules.link_open || function (tokens, idx, options, _env, self) {
        return self.renderToken(tokens, idx, options);
      };
      this.md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
        tokens[idx].attrSet('target', '_blank');
        tokens[idx].attrSet('rel', 'noopener noreferrer');
        return defaultRender(tokens, idx, options, env, self);
      };
    }
  }

  renderMarkdown(container, text) {
    if (this.md) {
      container.innerHTML = this.md.render(text);
      for (const li of container.querySelectorAll('li')) {
        const children = li.children;
        if (children.length === 1 && children[0].tagName === 'P') {
          li.innerHTML = children[0].innerHTML;
        }
      }
    } else {
      container.textContent = text;
    }
  }

  renderMessageContent(msg) {
    const content = document.createElement('div');
    content.className = 'content';

    if (msg.kind === 'media') {
      content.appendChild(this.renderMediaMessage(msg));
      return content;
    }

    if (msg.content) {
      const text = document.createElement('div');
      text.className = 'markdown-body';
      this.renderMarkdown(text, msg.content);
      content.appendChild(text);
    }

    if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
      const list = document.createElement('div');
      list.className = 'message-attachments';
      msg.attachments.forEach((attachment) => {
        const resolved = attachment.href ? { ...attachment, href: this.resolveHref(attachment.href) } : attachment;
        if (resolved.kind === 'image' && resolved.href) {
          const link = document.createElement('a');
          link.href = resolved.href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.className = 'media-image-link';
          const img = document.createElement('img');
          img.src = resolved.href;
          img.alt = resolved.name || 'Image';
          img.className = 'media-image';
          img.addEventListener('error', () => {
            link.replaceWith(this.renderAttachmentChip(resolved));
          }, { once: true });
          link.appendChild(img);
          list.appendChild(link);
        } else {
          list.appendChild(this.renderAttachmentChip(resolved));
        }
      });
      content.appendChild(list);
    }

    return content;
  }

  renderMediaMessage(msg) {
    const href = `${this.basePath}/api/media/${msg.message_id}?conversation_id=${encodeURIComponent(this.currentConversation?.id || '')}`;
    if (msg.media_type === 'image') {
      const link = document.createElement('a');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'media-image-link';
      const img = document.createElement('img');
      img.src = href;
      img.alt = msg.name || 'Image';
      img.className = 'media-image';
      link.appendChild(img);
      return link;
    }
    return this.renderAttachmentChip({
      kind: 'file',
      name: msg.name || 'download',
      size_label: Number.isFinite(msg.size) ? this.formatBytes(msg.size) : '',
      href
    });
  }

  renderAttachmentChip(attachment) {
    const wrapper = attachment.href ? document.createElement('a') : document.createElement('div');
    wrapper.className = `message-attachment ${attachment.kind === 'image' ? 'image' : 'file'}`;
    if (attachment.href) {
      wrapper.href = attachment.href;
      wrapper.target = '_blank';
      wrapper.rel = 'noopener noreferrer';
    }
    const icon = document.createElement('span');
    icon.className = 'attachment-icon';
    icon.textContent = attachment.kind === 'image' ? 'IMG' : 'FILE';
    const label = document.createElement('span');
    label.className = 'attachment-label';
    label.textContent = attachment.name || 'attachment';
    const size = document.createElement('span');
    size.className = 'attachment-size';
    size.textContent = attachment.size_label || '';
    wrapper.appendChild(icon);
    wrapper.appendChild(label);
    if (size.textContent) wrapper.appendChild(size);
    if (attachment.href) {
      const dl = document.createElement('span');
      dl.className = 'attachment-download';
      dl.textContent = '⬇';
      wrapper.appendChild(dl);
    }
    return wrapper;
  }
}

function showLogoutButton(basePath, user) {
  const btn = document.getElementById('logout-btn');
  if (!btn) return;
  btn.style.display = '';
  btn.addEventListener('click', async () => {
    await fetch(`${basePath}/api/logout`, { method: 'POST' });
    window.location.reload();
  });
}

const usageEventLabels = {
  login_success: 'signedIn', project_created: 'projectCreated', project_deleted: 'projectDeleted',
  conversation_created: 'conversationCreated', conversation_deleted: 'conversationDeleted',
  message_sent: 'messageSent', attachment_uploaded: 'attachmentUploaded', password_changed: 'passwordUpdated'
};

function formatUsageTime(timestamp) {
  return timestamp ? new Date(timestamp).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

function formatUsageBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function appendUsageEvents(container, events, includeUser = false) {
  container.textContent = '';
  if (!events?.length) {
    const empty = document.createElement('p'); empty.className = 'usage-empty'; empty.textContent = t('noActivity'); container.appendChild(empty);
    return;
  }
  events.forEach((event) => {
    const row = document.createElement('div'); row.className = 'usage-event';
    const label = document.createElement('span'); label.className = 'usage-event-label';
    label.textContent = `${includeUser ? `${event.username} · ` : ''}${t(usageEventLabels[event.event_type] || event.event_type)}`;
    const meta = document.createElement('span'); meta.className = 'usage-event-meta';
    const suffix = event.event_type === 'attachment_uploaded' ? ` · ${formatUsageBytes(event.details?.bytes)}`
      : event.event_type === 'message_sent' ? ` · ${event.details?.attachments || 0} attachment(s)` : '';
    meta.textContent = `${formatUsageTime(event.created_at)}${suffix}`;
    row.append(label, meta); container.appendChild(row);
  });
}

function setupUsageMonitoring(basePath, user) {
  if (!user) return;
  const button = document.getElementById('usage-btn');
  const modal = document.getElementById('usage-modal');
  const summary = document.getElementById('usage-summary');
  const events = document.getElementById('usage-events');
  if (!button || !modal || !summary || !events) return;
  button.style.display = '';
  const loadUsage = async () => {
    const response = await fetch(`${basePath}/api/usage/me`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load usage');
    summary.textContent = '';
    [
      [t('projects'), data.summary.projects], [t('conversations'), data.summary.conversations],
      [t('messagesSent'), data.summary.messages_sent], [t('attachments'), data.summary.attachments_uploaded],
      [t('uploaded'), formatUsageBytes(data.summary.uploaded_bytes)]
    ].forEach(([label, value]) => {
      const card = document.createElement('div'); card.className = 'usage-card';
      const number = document.createElement('span'); number.className = 'usage-value'; number.textContent = value;
      const caption = document.createElement('span'); caption.className = 'usage-label'; caption.textContent = label;
      card.append(number, caption); summary.appendChild(card);
    });
    appendUsageEvents(events, data.events);
  };
  button.addEventListener('click', async () => {
    modal.hidden = false;
    try { await loadUsage(); } catch (err) { summary.textContent = ''; appendUsageEvents(events, []); events.firstChild.textContent = err.message; }
  });
  document.getElementById('close-usage-modal').addEventListener('click', () => { modal.hidden = true; });
}

function setupSkillsGuide(basePath, user) {
  if (!user) return;
  const button = document.getElementById('guide-btn');
  const modal = document.getElementById('guide-modal');
  const list = document.getElementById('guide-list');
  if (!button || !modal || !list) return;
  button.style.display = '';
  const loadGuide = async () => {
    const response = await fetch(`${basePath}/api/capabilities`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load skills');
    list.textContent = '';
    data.capabilities.forEach((capability) => {
      const card = document.createElement('article'); card.className = 'guide-card';
      const header = document.createElement('div'); header.className = 'guide-card-header';
      const title = document.createElement('h3'); title.textContent = capability.title;
      const category = document.createElement('span'); category.className = 'guide-category';
      category.textContent = capability.connectionRequired ? `${capability.category} · ${t('connectFirst')}` : capability.category;
      header.append(title, category);
      const description = document.createElement('p'); description.textContent = capability.description;
      const how = document.createElement('p'); how.className = 'guide-how';
      const prefix = document.createElement('strong'); prefix.textContent = `${t('howToUse')} `;
      how.append(prefix, document.createTextNode(capability.how));
      card.append(header, description, how); list.appendChild(card);
    });
  };
  button.addEventListener('click', async () => {
    modal.hidden = false;
    try { await loadGuide(); } catch (err) { list.textContent = ''; const message = document.createElement('p'); message.className = 'usage-empty'; message.textContent = err.message; list.appendChild(message); }
  });
  document.getElementById('close-guide-modal').addEventListener('click', () => { modal.hidden = true; });
}

function setupUsageAudit(basePath, user) {
  if (user?.role !== 'admin') return;
  const button = document.getElementById('audit-btn');
  const modal = document.getElementById('audit-modal');
  const filter = document.getElementById('audit-user-filter');
  const summary = document.getElementById('audit-user-summary');
  const events = document.getElementById('audit-events');
  button.style.display = '';
  const loadAudit = async () => {
    const query = filter.value ? `?user_id=${encodeURIComponent(filter.value)}` : '';
    const response = await fetch(`${basePath}/api/admin/usage${query}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load audit');
    const selected = filter.value;
    filter.textContent = '';
    const all = document.createElement('option'); all.value = ''; all.textContent = t('allUsers'); filter.appendChild(all);
    data.users.forEach((account) => {
      const option = document.createElement('option'); option.value = account.id; option.textContent = account.username; filter.appendChild(option);
    });
    filter.value = selected;
    summary.textContent = '';
    const table = document.createElement('table');
    const head = document.createElement('thead'); const headerRow = document.createElement('tr');
    ['user', 'role', 'projects', 'conversations', 'messagesSent', 'attachments', 'lastActive'].forEach((key) => { const cell = document.createElement('th'); cell.textContent = t(key); headerRow.appendChild(cell); });
    head.appendChild(headerRow); table.appendChild(head);
    const body = document.createElement('tbody');
    data.users.forEach((account) => {
      const row = document.createElement('tr');
      [account.username, account.role, account.projects, account.conversations, account.messages_sent, account.attachments_uploaded, formatUsageTime(account.last_active_at)].forEach((value) => { const cell = document.createElement('td'); cell.textContent = value; row.appendChild(cell); });
      body.appendChild(row);
    });
    table.appendChild(body); summary.appendChild(table);
    appendUsageEvents(events, data.events, true);
  };
  button.addEventListener('click', async () => { modal.hidden = false; try { await loadAudit(); } catch (err) { summary.textContent = err.message; } });
  filter.addEventListener('change', () => loadAudit().catch((err) => { summary.textContent = err.message; }));
  document.getElementById('close-audit-modal').addEventListener('click', () => { modal.hidden = true; });
}

function formatEstimatedTokens(value) {
  const number = Number(value) || 0;
  if (number >= 1000000) return `${(number / 1000000).toFixed(2)}M`;
  if (number >= 1000) return `${(number / 1000).toFixed(1)}K`;
  return String(number);
}

function setupOperationsDashboard(basePath, user) {
  if (user?.role !== 'admin') return;
  const button = document.getElementById('dashboard-btn');
  const modal = document.getElementById('dashboard-modal');
  const summary = document.getElementById('dashboard-summary');
  const trend = document.getElementById('dashboard-trend');
  const users = document.getElementById('dashboard-users');
  const monitoring = document.getElementById('dashboard-monitoring');
  const period = document.getElementById('dashboard-period');
  const legendLabel = document.getElementById('dashboard-legend-label');
  if (!button || !modal || !summary || !trend || !users || !monitoring || !period || !legendLabel) return;
  button.style.display = '';

  const statCard = (label, value, hint) => {
    const card = document.createElement('article'); card.className = 'dashboard-card';
    const labelNode = document.createElement('span'); labelNode.className = 'dashboard-label'; labelNode.textContent = label;
    const valueNode = document.createElement('strong'); valueNode.className = 'dashboard-value'; valueNode.textContent = value;
    const hintNode = document.createElement('span'); hintNode.className = 'dashboard-hint'; hintNode.textContent = hint;
    card.append(labelNode, valueNode, hintNode); return card;
  };
  const loadDashboard = async () => {
    const response = await fetch(`${basePath}/api/admin/dashboard?days=14`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load dashboard');
    const totals = data.summary;
    const native = data.usage_source === 'native';
    legendLabel.textContent = native ? t('nativeUsage') : t('estimatedTokens');
    summary.textContent = '';
    [
      [native ? t('nativeTokens') : t('estimatedTokens'), formatEstimatedTokens(totals.total_tokens), native ? `${t('input')} ${formatEstimatedTokens(totals.input_tokens)} · ${t('cache')} ${formatEstimatedTokens(totals.cached_input_tokens)} · ${t('output')} ${formatEstimatedTokens(totals.output_tokens)}` : `${t('input')} ${formatEstimatedTokens(totals.input_tokens)} · ${t('output')} ${formatEstimatedTokens(totals.output_tokens)}`],
      [t('requests'), totals.requests, `${totals.messages_sent} ${t('messagesSent').toLowerCase()}`],
      [t('activeUsers'), `${totals.active_users} / ${totals.users}`, t('lastDays', { days: data.period_days })],
      [t('workspaces'), totals.projects, `${totals.conversations} ${t('conversations').toLowerCase()}`]
    ].forEach(([label, value, hint]) => summary.appendChild(statCard(label, value, hint)));
    period.textContent = t('lastDays', { days: data.period_days });
    trend.textContent = '';
    const maxTokens = Math.max(1, ...data.trend.map((entry) => entry.total_tokens));
    if (!data.trend.length) {
      const empty = document.createElement('p'); empty.className = 'usage-empty'; empty.textContent = t('noRoutedActivity'); trend.appendChild(empty);
    } else {
      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNs, 'svg'); svg.classList.add('dashboard-line-chart'); svg.setAttribute('viewBox', '0 0 1000 190'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Token trend for the last 14 days');
      const defs = document.createElementNS(svgNs, 'defs'); const gradient = document.createElementNS(svgNs, 'linearGradient'); gradient.setAttribute('id', 'chart-gradient'); gradient.setAttribute('x1', '0'); gradient.setAttribute('x2', '0'); gradient.setAttribute('y1', '0'); gradient.setAttribute('y2', '1'); const stopTop = document.createElementNS(svgNs, 'stop'); stopTop.setAttribute('offset', '0%'); stopTop.setAttribute('stop-color', '#32b5f1'); const stopBottom = document.createElementNS(svgNs, 'stop'); stopBottom.setAttribute('offset', '100%'); stopBottom.setAttribute('stop-color', '#32b5f1'); stopBottom.setAttribute('stop-opacity', '0'); gradient.append(stopTop, stopBottom); defs.appendChild(gradient); svg.appendChild(defs);
      const left = 25; const right = 10; const top = 14; const bottom = 30; const width = 1000 - left - right; const height = 190 - top - bottom;
      for (let grid = 0; grid < 4; grid += 1) { const y = top + height / 3 * grid; const line = document.createElementNS(svgNs, 'line'); line.setAttribute('class', 'chart-grid'); line.setAttribute('x1', left); line.setAttribute('x2', 1000 - right); line.setAttribute('y1', y); line.setAttribute('y2', y); svg.appendChild(line); }
      const points = data.trend.map((entry, index) => ({ entry, x: left + width * index / Math.max(1, data.trend.length - 1), y: top + height - entry.total_tokens / maxTokens * height }));
      const pointText = points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      const area = document.createElementNS(svgNs, 'path'); area.setAttribute('class', 'chart-area'); area.setAttribute('d', `M ${points[0].x.toFixed(1)} ${top + height} L ${pointText.replaceAll(',', ' ')} L ${points.at(-1).x.toFixed(1)} ${top + height} Z`); svg.appendChild(area);
      const path = document.createElementNS(svgNs, 'polyline'); path.setAttribute('class', 'chart-line'); path.setAttribute('points', pointText); svg.appendChild(path);
      points.forEach(({ entry, x, y }, index) => {
        if (entry.total_tokens > 0) { const dot = document.createElementNS(svgNs, 'circle'); dot.setAttribute('class', 'chart-dot'); dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('r', '3.4'); const title = document.createElementNS(svgNs, 'title'); title.textContent = `${entry.date}: ${formatEstimatedTokens(entry.total_tokens)} ${native ? t('nativeUsage') : t('estimatedTokens')} · ${entry.requests} ${t('requests')}`; dot.appendChild(title); svg.appendChild(dot); }
        if (index === 0 || index === data.trend.length - 1 || index % 3 === 0) { const label = document.createElementNS(svgNs, 'text'); label.setAttribute('class', 'chart-axis-label'); label.setAttribute('x', x); label.setAttribute('y', 181); label.setAttribute('text-anchor', index === 0 ? 'start' : index === data.trend.length - 1 ? 'end' : 'middle'); label.textContent = entry.date.slice(5); svg.appendChild(label); }
      });
      const tooltip = document.createElement('div'); tooltip.className = 'chart-tooltip'; tooltip.hidden = true;
      const showTooltip = (event) => {
        const rect = svg.getBoundingClientRect();
        // Match the SVG plot region exactly: it has a 25/10 viewBox-unit
        // gutter for labels, so using the full element width shifts hover.
        const plotLeft = rect.left + rect.width * left / 1000;
        const plotWidth = rect.width * width / 1000;
        const ratio = Math.min(1, Math.max(0, (event.clientX - plotLeft) / plotWidth));
        const index = Math.round(ratio * (data.trend.length - 1)); const entry = data.trend[index];
        tooltip.textContent = `${entry.date} · ${formatEstimatedTokens(entry.total_tokens)} ${native ? t('nativeUsage') : t('estimatedTokens')} · ${entry.requests} ${t('requests')}`;
        tooltip.hidden = false; tooltip.style.left = `${Math.min(Math.max(event.clientX - rect.left, 84), rect.width - 84)}px`;
      };
      svg.addEventListener('mousemove', showTooltip); svg.addEventListener('mouseenter', showTooltip); svg.addEventListener('mouseleave', () => { tooltip.hidden = true; });
      trend.append(svg, tooltip);
    }
    users.textContent = '';
    const maximum = Math.max(1, ...data.users.map((account) => account.total_tokens));
    if (!data.users.length) {
      const empty = document.createElement('p'); empty.className = 'usage-empty'; empty.textContent = t('noActiveAccounts'); users.appendChild(empty);
    } else {
      data.users.forEach((account) => {
        const row = document.createElement('div'); row.className = 'dashboard-user';
        const name = document.createElement('span'); name.className = 'dashboard-user-name'; name.textContent = account.username;
        const track = document.createElement('span'); track.className = 'dashboard-user-track'; const fill = document.createElement('i'); fill.style.width = `${Math.max(0, account.total_tokens / maximum * 100)}%`; track.appendChild(fill);
        const value = document.createElement('span'); value.className = 'dashboard-user-value'; value.textContent = formatEstimatedTokens(account.total_tokens);
        const meta = document.createElement('span'); meta.className = 'dashboard-user-meta'; meta.textContent = native ? `${account.requests} ${t('requests')} · ${t('input')} ${formatEstimatedTokens(account.input_tokens)} · ${t('cache')} ${formatEstimatedTokens(account.cached_input_tokens)} · ${t('output')} ${formatEstimatedTokens(account.output_tokens)} · ${t('reasoning')} ${formatEstimatedTokens(account.reasoning_output_tokens)}` : `${account.requests} ${t('requests')} · ${t('input')} ${formatEstimatedTokens(account.input_tokens)} · ${t('output')} ${formatEstimatedTokens(account.output_tokens)}`;
        row.append(name, track, value, meta); users.appendChild(row);
      });
    }
    monitoring.textContent = '';
    [
      [totals.monitoring_events, t('auditEvents')], [totals.messages_sent, t('messagesSent')],
      [totals.attachments_uploaded, t('attachments')], [totals.conversations, t('conversations')]
    ].forEach(([value, label]) => {
      const item = document.createElement('div'); const number = document.createElement('span'); number.textContent = value;
      const caption = document.createElement('small'); caption.textContent = label; item.append(number, caption); monitoring.appendChild(item);
    });
  };
  button.addEventListener('click', async () => {
    modal.hidden = false;
    try { await loadDashboard(); } catch (err) { summary.textContent = ''; summary.appendChild(statCard(t('dashboardUnavailable'), '—', err.message)); }
  });
  document.getElementById('close-dashboard-modal').addEventListener('click', () => { modal.hidden = true; });
}

function setupAccountManagement(basePath, user) {
  if (user?.role !== 'admin') return;
  const button = document.getElementById('account-btn');
  const modal = document.getElementById('account-modal');
  const error = document.getElementById('account-error');
  const list = document.getElementById('user-list');
  button.style.display = '';
  const loadUsers = async () => {
    const response = await fetch(`${basePath}/api/users`);
    const users = await response.json();
    list.textContent = '';
    users.forEach((account) => {
      const row = document.createElement('div'); row.className = 'user-row';
      const label = document.createElement('div'); label.textContent = account.username;
      const role = document.createElement('span'); role.textContent = account.role;
      label.appendChild(document.createTextNode(' ')); label.appendChild(role); row.appendChild(label);
      if (account.role !== 'admin') { const remove = document.createElement('button'); remove.textContent = 'Disable'; remove.addEventListener('click', async () => { if (!window.confirm(`Disable ${account.username}?`)) return; const response = await fetch(`${basePath}/api/users/${encodeURIComponent(account.id)}`, { method: 'DELETE' }); if (!response.ok) error.textContent = (await response.json()).error || 'Could not disable account'; else loadUsers(); }); row.appendChild(remove); }
      list.appendChild(row);
    });
  };
  button.addEventListener('click', async () => { error.textContent = ''; modal.hidden = false; await loadUsers(); });
  document.getElementById('close-account-modal').addEventListener('click', () => { modal.hidden = true; });
  document.getElementById('create-user-form').addEventListener('submit', async (event) => {
    event.preventDefault(); error.textContent = '';
    const response = await fetch(`${basePath}/api/users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: document.getElementById('new-username').value, password: document.getElementById('new-password').value, role: document.getElementById('new-role').value }) });
    const result = await response.json();
    if (!response.ok) { error.textContent = result.error || 'Could not create account'; return; }
    event.target.reset(); await loadUsers();
  });
}

function setupNodeControl(basePath, user) {
  if (user?.role !== 'admin') return;
  const button = document.getElementById('nodes-btn');
  const modal = document.getElementById('nodes-modal');
  const close = document.getElementById('close-nodes-modal');
  const form = document.getElementById('node-enrollment-form');
  const result = document.getElementById('node-enrollment-result');
  const list = document.getElementById('nodes-list');
  const detail = document.getElementById('node-detail');
  const sessionHeader = document.getElementById('node-session-header');
  const sessionPage = document.getElementById('node-session-page');
  const sessionContent = document.getElementById('node-session-content');
  const sessionChatLog = document.getElementById('node-session-chat-log');
  const sessionChatForm = document.getElementById('node-session-chat-form');
  const sessionChatInput = document.getElementById('node-session-chat-input');
  const sessionLog = document.getElementById('node-session-conversation-log');
  const sessionTaskForm = document.getElementById('node-session-task-form');
  const sessionCommand = document.getElementById('node-session-command');
  const sessionTitle = document.getElementById('node-session-page-title');
  const sessionMeta = document.getElementById('node-session-page-meta');
  const sessionStatus = document.getElementById('node-session-page-status');
  const connectionAlert = document.getElementById('node-session-connection-alert');
  if (!button || !modal || !close || !form || !result || !list || !detail || !sessionHeader) return;
  button.style.display = '';
  let refreshTimer = null;
  const sessionNodeId = new URLSearchParams(window.location.search).get('node') || window.location.pathname.match(/\/nodeControl\/session\/([^/]+)/)?.[1] || '';
  let nodeSession = null;
  let nodeSessionReady = Promise.resolve(null);
  let chatTimer = null;
  let chatLastId = 0;
  let currentNode = null;
  let confirmedNodeGoal = null;
  const isHighRiskGoal = (message) => /(^|\s)(sudo|rm\s+-rf|kill|shutdown|reboot|chmod\s+777)(\s|$)/i.test(message) || /(删除|清理|修改系统|安装|卸载|写入配置|执行命令|提权)/.test(message);
  const requestNodeConfirmation = (message) => {
    if (!sessionChatLog) return;
    const card = document.createElement('div'); card.className = 'node-risk-card';
    const text = document.createElement('p'); text.textContent = t('nodeRiskConfirm');
    const preview = document.createElement('pre'); preview.textContent = message;
    const confirm = document.createElement('button'); confirm.type = 'button'; confirm.className = 'node-session-run'; confirm.textContent = t('nodeConfirm');
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'node-risk-cancel'; cancel.textContent = t('nodeCancel');
    confirm.addEventListener('click', async () => {
      if (nodeSession?.id) await fetch(`${basePath}/api/admin/node-sessions/${encodeURIComponent(nodeSession.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'active' }) });
      confirmedNodeGoal = message; card.remove(); sessionChatForm?.requestSubmit();
    });
    cancel.addEventListener('click', () => card.remove());
    card.append(text, preview, confirm, cancel); sessionChatLog.appendChild(card); sessionChatLog.scrollTop = sessionChatLog.scrollHeight;
  };
  const renderNodePlan = (plan) => {
    if (!sessionChatLog || !plan) return;
    const card = document.createElement('div'); card.className = 'node-plan-card';
    const title = document.createElement('strong'); title.textContent = `${t('nodeTaskPlan')} · ${String(plan.risk_level || 'medium').toUpperCase()}`;
    const steps = document.createElement('ol'); (plan.steps || []).forEach((step) => { const item = document.createElement('li'); item.textContent = step; steps.appendChild(item); });
    card.append(title, steps); sessionChatLog.appendChild(card); sessionChatLog.scrollTop = sessionChatLog.scrollHeight;
  };
  const updateNodeConnection = (node) => {
    currentNode = node;
    if (!sessionStatus) return;
    sessionStatus.className = `node-status node-status-${node.status}`;
    sessionStatus.textContent = t(`node${node.status[0].toUpperCase()}${node.status.slice(1)}`);
    if (!connectionAlert) return;
    if (node.status === 'offline') {
      connectionAlert.hidden = false;
      connectionAlert.textContent = '';
      const text = document.createElement('span'); text.textContent = t('nodeNodeOffline');
      const reconnect = document.createElement('button'); reconnect.type = 'button'; reconnect.className = 'node-reconnect'; reconnect.textContent = t('nodeReconnect'); reconnect.addEventListener('click', () => refreshNodeConnection());
      connectionAlert.append(text, reconnect);
    } else {
      connectionAlert.hidden = true;
      connectionAlert.textContent = '';
    }
  };
  const refreshNodeConnection = async () => {
    if (!sessionNodeId) return;
    try {
      const response = await fetch(`${basePath}/api/admin/nodes`); const data = await response.json();
      const node = data.nodes?.find((item) => item.id === decodeURIComponent(sessionNodeId));
      if (node) updateNodeConnection(node);
    } catch { /* keep the last known state visible */ }
  };
  const renderNodeChat = (messages) => {
    if (!sessionChatLog) return;
    sessionChatLog.textContent = '';
    if (!messages?.length) { const empty = document.createElement('div'); empty.className = 'node-session-empty'; empty.textContent = t('nodeSessionReady'); sessionChatLog.appendChild(empty); return; }
    messages.forEach((message) => {
      const item = document.createElement('div'); item.className = `node-chat-message node-chat-${message.direction === 'in' ? 'user' : 'assistant'}`;
      const role = document.createElement('small'); role.textContent = message.direction === 'in' ? 'You' : 'Zylos';
      const body = document.createElement('div'); body.textContent = message.content || '';
      item.append(role, body); sessionChatLog.appendChild(item);
      chatLastId = Math.max(chatLastId, Number(message.id) || 0);
    });
    sessionChatLog.scrollTop = sessionChatLog.scrollHeight;
  };
  const loadNodeChat = async () => {
    if (!nodeSession?.project_id || !nodeSession?.conversation_id) return;
    const response = await fetch(`${basePath}/api/conversations?project_id=${encodeURIComponent(nodeSession.project_id)}&conversation_id=${encodeURIComponent(nodeSession.conversation_id)}&limit=100`);
    if (!response.ok) return;
    renderNodeChat(await response.json());
  };
  const renderSessionEvents = (events) => {
    if (!sessionLog) return;
    sessionLog.textContent = '';
    if (!events?.length) { const empty = document.createElement('div'); empty.className = 'node-session-empty'; empty.textContent = t('nodeSessionReady'); sessionLog.appendChild(empty); return; }
    events.filter((event) => event.event_type === 'task_requested' || event.event_type === 'task_result').forEach((event) => {
      const entry = document.createElement(event.event_type === 'task_result' ? 'pre' : 'div');
      entry.className = `node-session-entry ${event.event_type === 'task_result' ? 'node-session-entry-response' : 'node-session-entry-request'}`;
      const details = event.details || {};
      entry.textContent = event.event_type === 'task_requested'
        ? `${t('nodeTaskRequest')}: ${details.command || details.operation || event.task_id}`
        : `${event.status || 'completed'}\n${details.output || details.error || (details.data ? JSON.stringify(details.data, null, 2) : t('nodeCommandNoOutput'))}`;
      sessionLog.appendChild(entry);
    });
    sessionLog.scrollTop = sessionLog.scrollHeight;
  };
  const loadNodeSession = async (node) => {
    // The full-page entry can be opened without a query string by older tabs.
    // The node object is authoritative, so do not skip session creation merely
    // because the URL lost its `node` parameter.
    if (!node?.id || !sessionLog) return;
    const created = await fetch(`${basePath}/api/admin/node-sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ node_id: node.id }) });
    const createdData = await created.json();
    if (!created.ok) throw new Error(createdData.error || t('unavailable'));
    nodeSession = createdData.session;
    const sendButton = sessionChatForm?.querySelector('button[type="submit"]');
    if (sendButton) sendButton.disabled = false;
    const history = await fetch(`${basePath}/api/admin/node-sessions/${encodeURIComponent(nodeSession.id)}/events`);
    const historyData = await history.json();
    renderSessionEvents(historyData.events || []);
    // Prefer the node-local event log when the agent supports it. The cloud
    // history remains a compatibility fallback for older agents.
    const localHistory = await fetch(`${basePath}/api/admin/node-sessions/${encodeURIComponent(nodeSession.id)}/local-events`);
    if (localHistory.ok) {
      const localData = await localHistory.json();
      const events = (localData.events || []).map((event) => ({
        event_type: event.type,
        task_id: event.task_id,
        status: event.status,
        details: { command: event.command, output: event.output, error: event.error }
      }));
      if (events.length) renderSessionEvents(events);
    }
    await loadNodeChat();
    if (chatTimer) clearInterval(chatTimer);
    chatTimer = setInterval(() => loadNodeChat().catch(() => {}), 2500);
  };
  const closeNodeSession = async () => {
    if (!nodeSession?.id) return;
    // Leaving the node page is navigation, not session deletion. Keep the
    // user+node session active so its project, conversation and task history
    // are restored when the node is opened again.
    try { await fetch(`${basePath}/api/admin/node-sessions/${encodeURIComponent(nodeSession.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'active' }), keepalive: true }); } catch { /* navigation may already be underway */ }
    nodeSession = null;
  };
  const openSession = (node) => {
    const target = `${basePath}/nodeControl?node=${encodeURIComponent(node.id)}`;
    const link = document.createElement('a');
    link.href = target;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.click();
  };
  const showList = () => {
    if (sessionNodeId) { closeNodeSession().finally(() => window.location.assign(`${basePath}/nodeControl`)); return; }
    modal.classList.remove('node-session-active');
    sessionHeader.hidden = true;
    detail.hidden = true;
    form.hidden = false;
    list.hidden = false;
  };
  const renderDetail = (node) => {
    if (sessionNodeId && sessionPage && sessionContent) {
      modal.hidden = true;
      sessionPage.hidden = false;
      sessionTitle.textContent = node.name;
      sessionMeta.textContent = `${node.platform} · ${node.architecture} · ${node.agent_version}`;
      updateNodeConnection(node);
      sessionContent.appendChild(detail);
      const sendButton = sessionChatForm?.querySelector('button[type="submit"]');
      if (sendButton) sendButton.disabled = true;
      nodeSessionReady = loadNodeSession(node).catch((error) => {
        if (sessionLog) { sessionLog.textContent = ''; const taskMessage = document.createElement('div'); taskMessage.className = 'node-session-empty'; taskMessage.textContent = error.message; sessionLog.appendChild(taskMessage); }
        const message = document.createElement('div'); message.className = 'node-chat-message node-chat-error'; message.textContent = error.message; sessionChatLog?.appendChild(message);
        throw error;
      });
      setInterval(refreshNodeConnection, 5000);
    }
    modal.classList.add('node-session-active');
    sessionHeader.hidden = false;
    sessionHeader.textContent = '';
    const sessionBack = document.createElement('button'); sessionBack.type = 'button'; sessionBack.className = 'node-back'; sessionBack.textContent = `← ${t('nodeBack')}`; sessionBack.addEventListener('click', () => { closeNodeSession().finally(() => window.location.assign(`${basePath}/nodeControl`)); });
    const sessionHeaderTitle = document.createElement('div'); sessionHeaderTitle.className = 'node-session-title';
    const sessionName = document.createElement('strong'); sessionName.textContent = node.name;
    const sessionHeaderMeta = document.createElement('span'); sessionHeaderMeta.textContent = `${node.platform} · ${node.agent_version}`;
    const sessionBadge = document.createElement('span'); sessionBadge.className = `node-status node-status-${node.status}`; sessionBadge.textContent = t(`node${node.status[0].toUpperCase()}${node.status.slice(1)}`);
    sessionHeaderTitle.append(sessionName, sessionHeaderMeta, sessionBadge); sessionHeader.append(sessionBack, sessionHeaderTitle);
    form.hidden = true;
    list.hidden = true;
    detail.hidden = false;
    detail.textContent = '';
    const heading = document.createElement('div'); heading.className = 'node-detail-heading';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'node-back'; back.textContent = `← ${t('nodeBack')}`; back.addEventListener('click', showList);
    const title = document.createElement('h3'); title.textContent = node.name;
    heading.append(back, title); detail.appendChild(heading);
    const table = document.createElement('dl'); table.className = 'node-detail-grid';
    let versionDescription;
    [[t('nodeStatus'), t(`node${node.status[0].toUpperCase()}${node.status.slice(1)}`)], [t('nodeId'), node.id], [t('nodePlatform'), node.platform], [t('nodeArchitecture'), node.architecture], [t('nodeVersion'), node.agent_version], [t('nodeEnrolled'), formatUsageTime(node.enrolled_at)], [t('nodeLastSeen'), formatUsageTime(node.last_seen_at)]].forEach(([label, value]) => { const term = document.createElement('dt'); term.textContent = label; const description = document.createElement('dd'); description.textContent = value; if (label === t('nodeVersion')) versionDescription = description; table.append(term, description); });
    detail.appendChild(table);
    const capabilityNames = Array.isArray(node.capabilities) && node.capabilities.length ? node.capabilities.join(', ') : t('nodeP0Capabilities');
    const capabilities = document.createElement('p'); capabilities.className = 'node-capabilities'; capabilities.textContent = `${t('nodeCapabilities')}: ${capabilityNames}`; detail.appendChild(capabilities);
    if (node.last_error) { const error = document.createElement('p'); error.className = 'node-capabilities node-capabilities-error'; error.textContent = `${t('nodeLastError')}: ${node.last_error}`; detail.appendChild(error); }
    const commandPanel = document.createElement('div'); commandPanel.className = 'node-command-panel';
    const commandSelect = document.createElement('select'); [['system_info', t('nodeCommandSystemInfo')], ['working_directory', t('nodeCommandWorkingDirectory')], ['whoami', t('nodeCommandWhoami')]].forEach(([value, label]) => { const option = document.createElement('option'); option.value = value; option.textContent = label; commandSelect.appendChild(option); });
    const runCommand = document.createElement('button'); runCommand.className = 'node-open'; runCommand.textContent = t('nodeRunCommand');
    const commandOutput = document.createElement('pre'); commandOutput.className = 'node-command-output'; commandOutput.hidden = true;
    runCommand.addEventListener('click', async () => { runCommand.disabled = true; commandOutput.hidden = false; commandOutput.textContent = t('nodeCommandRunning'); try { const response = await fetch(`${basePath}/api/admin/nodes/${encodeURIComponent(node.id)}/commands`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: commandSelect.value }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || t('unavailable')); const taskId = data.task.id; let task; for (let attempt = 0; attempt < 40; attempt += 1) { await new Promise((resolve) => setTimeout(resolve, 500)); const result = await fetch(`${basePath}/api/admin/node-tasks/${encodeURIComponent(taskId)}`); task = (await result.json()).task; if (task && ['completed', 'failed', 'cancelled'].includes(task.status)) break; } const output = task?.output || task?.error || t('nodeCommandNoOutput'); commandOutput.textContent = output; const detectedVersion = /(?:^|\n)agent=([^\s\r\n]+)/i.exec(String(task?.output || ''))?.[1]; if (detectedVersion) { node.agent_version = detectedVersion; if (versionDescription) versionDescription.textContent = detectedVersion; sessionHeaderMeta.textContent = `${node.platform} · ${detectedVersion}`; } } catch (error) { commandOutput.textContent = error.message; } finally { runCommand.disabled = false; } });
    commandPanel.append(commandSelect, runCommand, commandOutput); detail.appendChild(commandPanel);
    const filePanel = document.createElement('div'); filePanel.className = 'node-command-panel';
    const filePath = document.createElement('input'); filePath.placeholder = t('nodeFilePath'); filePath.value = '.'; filePath.className = 'node-file-path';
    const fileContent = document.createElement('textarea'); fileContent.placeholder = t('nodeFileContent'); fileContent.className = 'node-file-content';
    const fileOutput = document.createElement('pre'); fileOutput.className = 'node-command-output'; fileOutput.hidden = true;
    const runFile = async (operation) => { fileOutput.hidden = false; fileOutput.textContent = t('nodeFileRunning'); const options = { method: operation === 'list' || operation === 'read' ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: filePath.value || '.', ...(operation === 'write' ? { content: btoa(unescape(encodeURIComponent(fileContent.value))) } : {}) }) }; const endpoint = operation === 'list' ? `${basePath}/api/admin/nodes/${encodeURIComponent(node.id)}/files` : operation === 'read' ? `${basePath}/api/admin/nodes/${encodeURIComponent(node.id)}/files/read` : `${basePath}/api/admin/nodes/${encodeURIComponent(node.id)}/files`; try { const response = await fetch(endpoint, options); const data = await response.json(); if (!response.ok) throw new Error(data.error || t('unavailable')); let task = data.task; for (let attempt = 0; attempt < 40 && task && !['completed', 'failed', 'cancelled'].includes(task.status); attempt += 1) { await new Promise((resolve) => setTimeout(resolve, 500)); task = (await (await fetch(`${basePath}/api/admin/node-tasks/${encodeURIComponent(task.id)}`)).json()).task; } fileOutput.textContent = task?.data ? JSON.stringify(task.data, null, 2) : (task?.error || t('nodeFileNoOutput')); } catch (error) { fileOutput.textContent = error.message; } };
    const listFiles = document.createElement('button'); listFiles.className = 'node-open'; listFiles.textContent = t('nodeFileList'); listFiles.addEventListener('click', () => runFile('list'));
    const readFile = document.createElement('button'); readFile.className = 'node-open'; readFile.textContent = t('nodeFileRead'); readFile.addEventListener('click', () => runFile('read'));
    const writeFile = document.createElement('button'); writeFile.className = 'node-open'; writeFile.textContent = t('nodeFileWrite'); writeFile.addEventListener('click', () => runFile('write'));
    filePanel.append(filePath, listFiles, readFile, writeFile, fileContent, fileOutput); detail.appendChild(filePanel);
    if (node.status !== 'revoked') {
      const revoke = document.createElement('button'); revoke.className = 'node-revoke'; revoke.textContent = t('revokeNode'); revoke.addEventListener('click', async () => { if (!window.confirm(t('revokeNodeConfirm', { node: node.name }))) return; const response = await fetch(`${basePath}/api/admin/nodes/${encodeURIComponent(node.id)}/revoke`, { method: 'POST' }); if (!response.ok) window.alert((await response.json()).error || t('unavailable')); else { showList(); await loadNodes(); } }); detail.appendChild(revoke);
    }
  };
  const render = (nodes) => {
    list.textContent = '';
    if (!nodes?.length) {
      const empty = document.createElement('p'); empty.className = 'usage-empty'; empty.textContent = t('noNodes'); list.appendChild(empty);
      return;
    }
    const table = document.createElement('table');
    const head = document.createElement('thead'); const header = document.createElement('tr');
    ['nodeName', 'nodePlatform', 'nodeVersion', 'nodeStatus', 'nodeLastSeen', ''].forEach((key) => { const cell = document.createElement('th'); cell.textContent = key ? t(key) : ''; header.appendChild(cell); });
    head.appendChild(header); table.appendChild(head);
    const body = document.createElement('tbody');
    nodes.forEach((node) => {
      const row = document.createElement('tr');
      const name = document.createElement('td'); name.textContent = node.name;
      const platform = document.createElement('td'); platform.textContent = `${node.platform} · ${node.architecture}`;
      const version = document.createElement('td'); version.textContent = node.agent_version;
      const status = document.createElement('td'); const badge = document.createElement('span'); badge.className = `node-status node-status-${node.status}`; badge.textContent = t(`node${node.status[0].toUpperCase()}${node.status.slice(1)}`); status.appendChild(badge);
      const seen = document.createElement('td'); seen.textContent = formatUsageTime(node.last_seen_at);
      const actions = document.createElement('td');
      const open = document.createElement('button'); open.className = 'node-open'; open.textContent = t('nodeOpen'); open.addEventListener('click', () => openSession(node)); actions.appendChild(open);
      if (node.status !== 'revoked') {
        const revoke = document.createElement('button'); revoke.className = 'node-revoke'; revoke.textContent = t('revokeNode');
        revoke.addEventListener('click', async () => {
          if (!window.confirm(t('revokeNodeConfirm', { node: node.name }))) return;
          const response = await fetch(`${basePath}/api/admin/nodes/${encodeURIComponent(node.id)}/revoke`, { method: 'POST' });
          if (!response.ok) window.alert((await response.json()).error || t('unavailable'));
          else await loadNodes();
        });
        actions.appendChild(revoke);
      }
      row.append(name, platform, version, status, seen, actions); body.appendChild(row);
    });
    table.appendChild(body); list.appendChild(table);
  };
  const loadNodes = async () => {
    const response = await fetch(`${basePath}/api/admin/nodes`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load nodes');
    render(data.nodes);
    return data.nodes;
  };
  const closeModal = () => {
    if (sessionNodeId) { closeNodeSession().finally(() => window.location.assign(`${basePath}/nodeControl`)); return; }
    modal.hidden = true;
    showList();
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  };
  document.getElementById('node-session-page-back')?.addEventListener('click', () => { closeNodeSession().finally(() => window.location.assign(`${basePath}/nodeControl`)); });
  sessionChatForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = sessionChatInput?.value.trim();
    if (!message) return;
    // A failed first bootstrap must not poison the send path forever.  Older
    // tabs can recover by creating the session again from the current node.
    try { await nodeSessionReady; } catch { nodeSessionReady = Promise.resolve(null); }
    if (!nodeSession && currentNode?.id) {
      // Recover old tabs whose initial page bootstrap was skipped or interrupted.
      await loadNodeSession(currentNode);
    }
    let plan = null;
    if (nodeSession?.id && confirmedNodeGoal !== message) {
      try {
        const planResponse = await fetch(`${basePath}/api/admin/node-sessions/${encodeURIComponent(nodeSession.id)}/plan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: message }) });
        const planData = await planResponse.json();
        if (planResponse.ok) { plan = planData.plan; renderNodePlan(plan); }
      } catch { /* policy fallback below remains conservative */ }
    }
    if ((plan?.confirmation_required || isHighRiskGoal(message)) && confirmedNodeGoal !== message) {
      if (nodeSession?.id) await fetch(`${basePath}/api/admin/node-sessions/${encodeURIComponent(nodeSession.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'waiting_confirmation' }) });
      requestNodeConfirmation(message); return;
    }
    confirmedNodeGoal = null;
    sessionChatInput.disabled = true;
    try {
      if (!nodeSession?.project_id || !nodeSession?.conversation_id) throw new Error(t('unavailable'));
      const response = await fetch(`${basePath}/api/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, projectId: nodeSession.project_id, conversationId: nodeSession.conversation_id }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t('unavailable'));
      sessionChatInput.value = '';
      await loadNodeChat();
    } catch (error) {
      const failure = document.createElement('div'); failure.className = 'node-chat-message node-chat-error'; failure.textContent = error.message; sessionChatLog?.appendChild(failure);
    } finally { sessionChatInput.disabled = false; sessionChatInput.focus(); }
  });
  sessionTaskForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!currentNode?.id || !sessionLog) return;
    const command = sessionCommand.value;
    const entry = document.createElement('div'); entry.className = 'node-session-entry node-session-entry-request'; entry.textContent = `${t('nodeTaskRequest')}: ${command}`; sessionLog.appendChild(entry);
    const responseEntry = document.createElement('pre'); responseEntry.className = 'node-session-entry node-session-entry-response'; responseEntry.textContent = t('nodeCommandRunning'); sessionLog.appendChild(responseEntry); sessionLog.scrollTop = sessionLog.scrollHeight;
    try {
      const response = await fetch(`${basePath}/api/admin/nodes/${encodeURIComponent(currentNode.id)}/commands`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, session_id: nodeSession?.id }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || t('unavailable'));
      let task = data.task;
      for (let attempt = 0; attempt < 40 && task && !['completed', 'failed', 'cancelled'].includes(task.status); attempt += 1) { await new Promise((resolve) => setTimeout(resolve, 500)); task = (await (await fetch(`${basePath}/api/admin/node-tasks/${encodeURIComponent(task.id)}`)).json()).task; }
      responseEntry.textContent = task?.output || task?.error || t('nodeCommandNoOutput');
      if (nodeSession?.id) { const history = await fetch(`${basePath}/api/admin/node-sessions/${encodeURIComponent(nodeSession.id)}/events`); renderSessionEvents((await history.json()).events || []); }
    } catch (error) { responseEntry.textContent = error.message; }
    sessionLog.scrollTop = sessionLog.scrollHeight;
  });
  button.addEventListener('click', async () => {
    result.hidden = true; result.textContent = ''; modal.hidden = false;
    try { const nodes = await loadNodes(); if (sessionNodeId) { const node = nodes.find((item) => item.id === decodeURIComponent(sessionNodeId)); if (node) renderDetail(node); else { list.textContent = ''; const message = document.createElement('p'); message.className = 'usage-empty'; message.textContent = t('nodeSessionNotFound'); list.appendChild(message); } } } catch (error) { list.textContent = ''; const message = document.createElement('p'); message.className = 'usage-empty'; message.textContent = error.message; list.appendChild(message); if (connectionAlert) { connectionAlert.hidden = false; connectionAlert.textContent = `节点接口错误：${error.message}`; } }
    if (!refreshTimer) refreshTimer = setInterval(() => { if (!modal.hidden) loadNodes().catch(() => {}); }, 15_000);
  });
  if (window.location.pathname.replace(/\/$/, '').endsWith('/nodeControl') || sessionNodeId) setTimeout(() => button.click(), 0);
  close.addEventListener('click', closeModal);
  form.addEventListener('submit', async (event) => {
    event.preventDefault(); result.hidden = true; result.textContent = '';
    const response = await fetch(`${basePath}/api/admin/node-enrollment-tokens`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: document.getElementById('node-enrollment-label').value, expires_minutes: document.getElementById('node-enrollment-minutes').value })
    });
    const data = await response.json();
    if (!response.ok) { result.textContent = data.error || t('unavailable'); result.hidden = false; return; }
    const title = document.createElement('strong'); title.textContent = `${t('enrollmentCode')}: `;
    const code = document.createElement('code'); code.textContent = data.code;
    const hint = document.createElement('small'); hint.textContent = t('enrollmentCodeHint');
    result.textContent = ''; result.append(title, code, hint); result.hidden = false;
  });
}

function setupPasswordChange(basePath) {
  const button = document.getElementById('change-password-btn');
  const modal = document.getElementById('change-password-modal');
  const form = document.getElementById('change-password-form');
  const error = document.getElementById('change-password-error');
  if (!button || !modal || !form || !error) return;
  button.style.display = '';
  button.addEventListener('click', () => {
    error.textContent = '';
    form.reset();
    modal.hidden = false;
    document.getElementById('current-password')?.focus();
  });
  document.getElementById('close-change-password-modal')?.addEventListener('click', () => { modal.hidden = true; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    const currentPassword = document.getElementById('current-password').value;
    const newPassword = document.getElementById('next-password').value;
    const confirmPassword = document.getElementById('confirm-password').value;
    if (newPassword !== confirmPassword) {
      error.textContent = t('passwordsDoNotMatch');
      return;
    }
    const response = await fetch(`${basePath}/api/auth/password`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      error.textContent = result.error || t('unavailable');
      return;
    }
    window.alert(t('passwordUpdated'));
    window.location.reload();
  });
}

/**
 * Auth guard - check if login is required before showing chat
 */
async function checkAuth() {
  setupLanguageSwitcher();
  const loginScreen = document.getElementById('login-screen');
  const chatScreen = document.getElementById('chat-screen');
  const loginForm = document.getElementById('login-form');
  const loginError = document.getElementById('login-error');
  const basePath = window.location.pathname.startsWith('/console') ? '/console' : '';

  try {
    const res = await fetch(`${basePath}/api/auth`);
    const auth = await res.json();

    if (!auth.required || auth.authenticated) {
      // No password set, or already authenticated
      chatScreen.style.display = '';
      showLogoutButton(basePath, auth.user);
      setupSkillsGuide(basePath, auth.user);
      setupUsageMonitoring(basePath, auth.user);
      setupOperationsDashboard(basePath, auth.user);
      setupUsageAudit(basePath, auth.user);
      setupNodeControl(basePath, auth.user);
      setupAccountManagement(basePath, auth.user);
      setupPasswordChange(basePath);
      new ZylosConsole(auth.timezone, auth.user);
      return;
    }

    // Show login screen
    loginScreen.style.display = '';
    chatScreen.style.display = 'none';

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      loginError.textContent = '';
      const username = document.getElementById('login-username').value;
      const password = document.getElementById('login-password').value;
      const remember = document.getElementById('login-remember')?.checked ?? true;

      const loginRes = await fetch(`${basePath}/api/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, remember }),
      });
      const result = await loginRes.json();

      if (result.success) {
        loginScreen.style.display = 'none';
        chatScreen.style.display = '';
        showLogoutButton(basePath, result.user);
        setupSkillsGuide(basePath, result.user);
        setupUsageMonitoring(basePath, result.user);
        setupOperationsDashboard(basePath, result.user);
        setupUsageAudit(basePath, result.user);
        setupNodeControl(basePath, result.user);
        setupAccountManagement(basePath, result.user);
        setupPasswordChange(basePath);
        new ZylosConsole(result.timezone, result.user);
      } else {
        loginError.textContent = result.error || 'Login failed';
      }
    });
  } catch (err) {
    // Can't reach server, just show chat (will show connection error)
    chatScreen.style.display = '';
    new ZylosConsole();
  }
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', checkAuth);
