var edaEsbuildExportName = (() => {
  const EDAGIT_SERVER_URL = 'http://127.0.0.1:19876';

  function notify(msg, type) {
    try {
      if (typeof eda !== 'undefined' && eda.sys_ToastMessage && eda.sys_ToastMessage.showMessage) {
        eda.sys_ToastMessage.showMessage(msg, type || 'info');
        return;
      }
    } catch {
      // Fall through to console log
    }
    console.log('[edagit]', msg);
  }

  /**
   * Optional lifecycle hook called when EasyEDA Pro activates the extension.
   */
  function activate() {}

  /**
   * Open the embedded edagit PCB Git Desktop workbench panel inside EasyEDA Pro.
   */
  async function openWorkbench() {
    if (typeof eda === 'undefined' || !eda.sys_IFrame || !eda.sys_IFrame.openIFrame) {
      notify('edagit: 当前环境不支持 eda.sys_IFrame.openIFrame', 'warning');
      return;
    }

    try {
      await eda.sys_IFrame.openIFrame(
        '/iframe/index.html',
        1180,
        760,
        'edagit-workbench',
        {
          title: 'edagit — PCB Git Desktop',
          maximizeButton: true,
          minimizeButton: true,
        },
      );
    } catch {
      try {
        await eda.sys_IFrame.openIFrame('/iframe/index.html', 1180, 760, 'edagit-workbench');
      } catch (err) {
        notify(
          `edagit: 打开工作台窗口失败 (${err && err.message ? err.message : String(err)})`,
          'error',
        );
      }
    }
  }

  /**
   * Trigger a quick local checkpoint via the local `edagit serve` backend.
   */
  async function quickCheckpoint() {
    try {
      const res = await fetch(`${EDAGIT_SERVER_URL}/api/checkpoint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (data && data.ok && data.checkpoint) {
        notify(`edagit: 已创建快照 checkpoint:${data.checkpoint.name}`, 'success');
      } else {
        notify(`edagit: 快照失败 (${data?.error || res.status})`, 'error');
      }
    } catch {
      notify('edagit: 未检测到本地服务，请先运行 edagit serve <项目目录>', 'warning');
    }
  }

  return {
    activate,
    openWorkbench,
    quickCheckpoint,
  };
})();
