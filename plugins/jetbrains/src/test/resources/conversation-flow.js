(async () => {
  const phase = window.__cgPhase;
  window.__cgCalls ??= [];
  window.__cgExecution ??= [];
  window.__cgProcessStates ??= [];
  window.__cgApprovalCount ??= 0;
  if (!window.__cgObserved) {
    window.__cgObserved = true;
    new MutationObserver(() => {
      const state = document.querySelector('.development-current-status')?.textContent;
      if (state && !window.__cgProcessStates.includes(state)) window.__cgProcessStates.push(state);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    const original = window.codeghostPost;
    window.codeghostPost = message => { window.__cgCalls.push({ type: message.type, id: message.id, operation: message.operation,
      text: message.type === 'draft' || message.type === 'send' ? message.text : undefined }); original(message); };
    window.addEventListener('codeghost', event => { for (const item of event.detail.events ?? []) {
      if (item.type === 'approval') window.__cgApprovalCount++;
      if (item.type === 'history') window.__cgCalls.push({ event: 'history', sessionId: item.data?.sessionId, messages: item.data?.messages?.length });
      if (item.type === 'contextAdded') window.__cgCalls.push({ event: 'contextAdded', paths: item.paths?.length });
      if (item.type === 'reply' || item.type === 'notice') window.__cgCalls.push({ event: item.type, id: item.id, error: item.error, message: item.message });
      if (['error', 'result', 'finished'].includes(item.type)) {
        window.__cgExecution.push(item);
        if (item.type === 'finished' && !item.success) window.__cgExecutionFailed = item.message;
      }
    } });
    window.addEventListener('codeghost', event => { if (event.detail.type === 'snapshot') window.__cgLastSnapshot = {
      status: event.detail.status, discovering: event.detail.discovering, querying: event.detail.querying, runtime: event.detail.runtime,
    }; });
  }
  if (!document.querySelector('textarea')) { setTimeout(() => window.__cgReport({ phase, error: 'JCEF页面尚未就绪' }), 1000); return; }
  const wait = async (read, label, milliseconds = 60000) => {
    const started = Date.now();
    while (Date.now() - started < milliseconds) {
      const value = read(); if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(label + '；页面：' + document.body.innerText.slice(-3000) + '；输入：' + document.querySelector('textarea')?.value
      + '；消息：' + JSON.stringify(window.__cgCalls.slice(-30)) + '；宿主：' + JSON.stringify(window.__cgLastSnapshot));
  };
  const button = label => document.querySelector('button[aria-label="' + label + '"]');
  const named = label => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label);
  const fill = (input, value) => {
    Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  try {
    if (phase === 'reference') {
      fill(document.querySelector('textarea[aria-label="任务输入框"]'), '引用前草稿');
      window.__cgReport({ phase: 'reference-ready' });
      const editor = await wait(() => {
        const field = document.querySelector('textarea[aria-label="任务输入框"]');
        return field && document.querySelectorAll('.ide-composer .file-reference-chip').length === 2 ? field : null;
      }, '原生右键引用没有进入当前输入框');
      if (editor.value !== '引用前草稿' || document.querySelectorAll('.ide-composer .file-reference-chip').length !== 2) {
        throw Error('引用覆盖原草稿或重复引用被重复插入：' + editor.value);
      }
      await wait(() => document.activeElement === editor, '引用后输入区没有获得焦点');
      // 两次原生动作都异步回送并聚焦输入框；等待回执和焦点完成后再打开浮层，避免测试自身将其关闭。
      await wait(() => window.__cgCalls.filter(item => item.event === 'contextAdded').length === 2, '重复引用动作尚未完成');
      const referencedDraft = window.__cgCalls.filter(item => item.type === 'draft').at(-1)?.text || '';
      if (referencedDraft.includes('引用本地路径') || !referencedDraft.includes('引用示例 file.ts')) throw Error('发送草稿仍包含解释前缀或丢失路径');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.querySelector('button[aria-label="上下文用量"]').click();
      await wait(() => document.querySelectorAll('.ide-context-item').length === 2, '结构化引用丢失或重复');
      if (window.__cgCalls.some(item => item.type === 'send')) throw Error('文件引用不应自动发送任务');
      document.querySelector('button[aria-label="上下文用量"]').click();
      editor.focus();
      window.__cgReport({ phase, referencesVisible: true, noSend: true, draft: editor.value });
      return;
    } else if (phase === 'open') {
      const composer = await wait(() => document.querySelector('.ide-composer'), '输入区尚未就绪');
      const editor = composer.querySelector('.cg-composer-editor'), toolbar = composer.querySelector('.cg-composer-toolbar');
      if (!editor || !toolbar || composer.querySelector('.cg-composer-context,.ctrl-reasoning,.ide-task-status')) {
        throw Error('输入区没有恢复单行底栏或残留重复思考/任务统计');
      }
      if (editor.getBoundingClientRect().bottom > toolbar.getBoundingClientRect().top + 1
        || !toolbar.querySelector('.ctrl-submit .context-meter')) { throw Error('编辑区与上下文位置不正确'); }
      window.__cgComposerRestored = true;
      if (window.__cgSelectedSession !== 'pc-resume-fixture') {
        if (!window.__cgSettingsChecked) {
          (await wait(() => button('设置') && !button('设置').disabled && button('设置'), '设置入口未可用')).click();
          const selectSetting = async label => {
            (await wait(() => document.querySelector('.ide-settings-layout nav button[aria-label="' + label + '"]'), '设置分类缺失：' + label)).click();
          };
          await selectSetting('常规');
          (await wait(() => named('日常偏好'), '共享常规偏好未读取')).click();
          const toggle = await wait(() => document.querySelector('button[role=switch][aria-label="修改后自动验证"]'), '缺少共享自动验证');
          const previous = toggle.getAttribute('aria-checked');
          toggle.click();
          await new Promise(resolve => setTimeout(resolve, 800));
          await wait(() => document.querySelector('.autosave-indicator')?.textContent.includes('已保存'), '共享常规偏好未保存');
          if (document.querySelector('button[role=switch][aria-label="修改后自动验证"]').getAttribute('aria-checked') === previous) { throw Error('常规偏好没有改变'); }
          document.querySelector('button[role=switch][aria-label="修改后自动验证"]').click();
          await new Promise(resolve => setTimeout(resolve, 800));
          await wait(() => document.querySelector('.autosave-indicator')?.textContent.includes('已保存'), '共享偏好恢复未保存');
          await selectSetting('用量');
          await wait(() => document.querySelector('.usage-dashboard .usage-metrics-four'), '本地真实用量控制台未读取');
          if (document.querySelectorAll('.usage-heat-cell').length !== 60) { throw Error('活动窗口不是实际60天保留范围'); }
          await selectSetting('项目管理');
          await wait(() => document.querySelector('.projects-table tbody tr'), '原生项目元数据未读取');
          await selectSetting('帮助与诊断');
          (await wait(() => named('共享记录与配置'), '缺少诊断折叠分组')).click();
          const checks = await wait(() => {
            const items = [...document.querySelectorAll('.support-pane button')].filter(item => item.textContent.trim() === '检查' && item.getClientRects().length);
            return items.length === 2 ? items : null;
          }, '诊断分组尚未完成展开');
          checks[0].click(); await wait(() => document.querySelector('.support-pane [role=status]')?.textContent.includes('已读取'), '配置诊断未到达本地核心');
          await selectSetting('关于');
          if (document.querySelector('.ide-settings .ide-management')) { throw Error('关于页仍重复渲染通用兜底'); }
          (await wait(() => button('返回对话') && !button('返回对话').disabled && button('返回对话'), '设置返回不可用')).click();
          await wait(() => !document.querySelector('.ide-settings'), '设置保存后未返回对话');
          window.__cgSettingsChecked = true;
          window.__cgReport({ phase: 'settings', status: 'passed', checks: 6 });
        }
        (await wait(() => button('历史会话') && !button('历史会话').disabled && button('历史会话'), '历史入口未可用')).click();
        await wait(() => document.querySelector('.ide-history'), '历史列表未打开');
        if (document.querySelector('.ide-composer') || document.querySelector('.ide-task-status')) {
          throw Error('历史视图仍残留输入区或上一轮统计');
        }
        window.__cgHistoryClean = true;
        window.__cgReport({ phase: 'history', historyClean: true });
        (await wait(() => named('PC同步会话'), '无法读取PC历史')).click();
      }
      await wait(() => document.body.innerText.includes('PC_HISTORY_ANCHOR'), 'PC历史没有恢复到聊天流');
    } else if (phase === 'continue' || phase === 'fresh') {
      if (phase === 'continue') await wait(() => document.body.innerText.includes('PC_HISTORY_ANCHOR'), 'PC历史没有恢复到聊天流');
      else await wait(() => document.querySelector('.ide-brand-empty'), '新标签没有显示空状态');
      if (window.__cgAutonomous) {
        if (phase === 'continue') {
          (await wait(() => document.querySelector('.cg-execution-trigger:not(:disabled)'), '执行方式菜单不可用')).click();
          const choice = await wait(() => [...document.querySelectorAll('[role=menuitemradio]')]
            .find(item => item.querySelector('strong')?.textContent === '放手去做'), '缺少放手去做选项');
          if (choice.disabled) throw Error('放手去做仍被禁用');
          choice.click();
        }
        await wait(() => document.querySelector('.cg-execution-trigger')?.textContent.includes('放手去做'), '自主模式没有保存或被新标签降级');
      }
      const input = await wait(() => document.querySelector('textarea[aria-label="任务输入框"]'), '缺少输入区');
      fill(input, phase === 'continue' ? 'CONTINUE_PC_TASK' : 'NEW_CHAT_TASK');
      await wait(() => window.__cgCalls.some(item => item.type === 'draft' && item.text === (phase === 'continue' ? 'CONTINUE_PC_TASK' : 'NEW_CHAT_TASK')), '输入未同步到宿主', 10000);
      window.codeghostPost({ type: 'inspect', id: 'background-before-send-' + phase, operation: 'configuration' });
      (await wait(() => button('发送任务') && !button('发送任务').disabled && button('发送任务'), '发送按钮不可用')).click();
      await wait(() => {
        if (window.__cgExecutionFailed) throw Error(window.__cgExecutionFailed + '；回执：' + JSON.stringify(window.__cgExecution));
        const approval = named('允许一次');
        if (approval) {
          if (window.__cgAutonomous) throw Error('自主模式的普通文件或测试操作不应再次审批');
          const details = document.querySelector('.ide-approval');
          if (!details?.textContent.includes('fixture.txt')) throw Error('审批超出独立夹具文件');
          approval.click();
        }
        return document.body.innerText.includes(phase === 'continue' ? 'CONTINUED_OK' : 'NEW_CHAT_OK') && !button('停止执行');
      }, '任务没有真实完成');
      if (phase === 'continue') {
        const metrics = await wait(() => document.querySelector('.ide-turn:last-child .task-usage'), '轮末共享统计缺失');
        if (metrics.open || document.querySelector('.ide-message-actions small')) throw Error('统计未按PC样式收纳');
        metrics.querySelector('summary').click();
        if (!['输入', '输出', '耗时'].every(label => metrics.textContent.includes(label))) throw Error('共享统计字段缺失');
        metrics.querySelector('summary').click();
        const navigation = await wait(() => document.querySelector('.ide-history-navigation'), '左侧历史导航缺失');
        if (navigation.getBoundingClientRect().width > 32 || navigation.querySelectorAll('.chat-task-list li').length < 2) throw Error('历史轮次导航布局或数据缺失');
        navigation.querySelector('.chat-task-list button').click();
        await wait(() => document.activeElement?.matches('[data-ide-turn]'), '点击历史导航未定位消息');
        navigation.querySelector('[aria-label="返回最新对话"]').click();
        await wait(() => { const scroll = document.querySelector('.ide-transcript'); return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 4; }, '历史导航无法返回最新');
        window.__cgMetricsNavigation = true;
        button('上下文用量').click();
        const context = await wait(() => document.querySelector('.ide-context-popover'), '共享上下文面板缺失');
        const categories = [...context.querySelectorAll('section[aria-label="上下文构成"] li > span:first-child')].map(item => item.textContent);
        if (JSON.stringify(categories) !== JSON.stringify(['消息', '系统工具', '技能', '系统提示词', 'MCP 工具', '其他'])) {
          throw Error('上下文六类组成与PC不一致：' + JSON.stringify(categories));
        }
        if (!context.querySelector('.context-popover-segments') || !context.querySelector('.context-popover-cache')
          || [...context.querySelectorAll('button')].some(item => item.textContent.includes('整理上下文'))) {
          throw Error('上下文分类、缓存或插件操作边界不正确');
        }
        window.__cgContextComposition = true;
        button('上下文用量').click();
        await wait(() => document.querySelector('.response-code-block .hljs-string'), '最终代码没有语法高亮');
        if (document.querySelectorAll('.response-code-block').length !== 1 || !document.querySelector('.response-table table')) {
          throw Error('最终代码或表格重复/缺失');
        }
        if (!window.__cgProcessStates.includes('正在等待模型响应') || !window.__cgProcessStates.includes('正在分析与处理')) {
          throw Error('实际流式过程中缺少等待或思考状态：' + JSON.stringify(window.__cgProcessStates));
        }
        const process = await wait(() => document.querySelector('.ide-assistant .development-process-toggle'), '重载后缺少共享过程入口');
        if (process.getAttribute('aria-expanded') !== 'false') throw Error('过程不应默认展开');
        process.click();
        await wait(() => document.querySelector('.reasoning-panel') && document.querySelector('.development-timeline'), '展开后过程记录缺失');
        if (document.querySelector('.reasoning-panel').open) throw Error('思考摘要不应自动展开');
        if (document.querySelector('.expandable-code')?.dataset.collapsed !== 'false') throw Error('最终代码被收起');
        for (const resource of document.querySelectorAll('.response-image')) resource.querySelector('button').click();
        await wait(() => [...document.querySelectorAll('.response-image img')].length === 2
          && [...document.querySelectorAll('.response-image img')].every(item => item.complete && item.naturalWidth > 0), '本地PNG/SVG未完整显示');
        window.__cgParity = true;
      }
    } else if (phase === 'rename' || phase === 'delete') {
      await wait(() => {
        if (button('刷新会话')?.disabled !== false) return false;
        const tab = document.querySelector('.ide-conversation-tab [aria-selected="true"]:not(:disabled)');
        if (!tab) return false;
        const rect = tab.getBoundingClientRect();
        if (!named('重命名')) tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
          button: 2, buttons: 2, clientX: rect.left + 8, clientY: rect.bottom }));
        return Boolean(named('重命名'));
      }, '空闲会话的右键菜单未打开');
      if (phase === 'rename') {
        (await wait(() => named('重命名'), '右键菜单未打开')).click();
        const input = await wait(() => document.querySelector('.cg-context-menu input'), '重命名表单未打开');
        fill(input, 'PC与插件同步名称'); named('确定重命名').click();
        await wait(() => !document.querySelector('.cg-context-menu input'), '名称未保存');
        await new Promise(resolve => setTimeout(resolve, 300));
      } else {
        (await wait(() => {
          const target = named('删除共享对话'); return target && !target.disabled ? target : null;
        }, '共享删除菜单不可用')).click();
        await wait(() => !named('删除共享对话') && document.querySelector('.ide-brand-empty'), '删除后仍展示旧记录');
      }
    }
    window.__cgReport({ phase, parity: window.__cgParity, contextComposition: window.__cgContextComposition, metricsNavigation: window.__cgMetricsNavigation, historyClean: window.__cgHistoryClean, processStates: window.__cgProcessStates,
      approvalCount: window.__cgApprovalCount, permission: document.querySelector('.cg-execution-trigger')?.textContent,
      composerRestored: Boolean(window.__cgComposerRestored),
      text: document.body.innerText.slice(-5000) });
  } catch (error) { window.__cgReport({ phase, error: String(error) }); }
})();
