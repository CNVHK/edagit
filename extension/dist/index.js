const EDAGIT_SERVER_URL = 'http://127.0.0.1:19876';

/**
 * Open the embedded edagit PCB Git Desktop workbench panel inside EasyEDA Pro.
 */
export async function openWorkbench() {
  if (typeof eda === 'undefined' || !eda.sys_IFrame) {
    console.warn('[edagit] eda.sys_IFrame is unavailable in this environment.');
    return;
  }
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
}

/**
 * Trigger a quick local checkpoint via the local `edagit serve` backend.
 */
export async function quickCheckpoint() {
  const notify = (msg, type = 'info') => {
    if (typeof eda !== 'undefined' && eda.sys_ToastMessage) {
      eda.sys_ToastMessage.showMessage(msg, type);
    } else {
      console.log('[edagit]', msg);
    }
  };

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
    notify(
      'edagit: 未检测到本地服务，请先运行 edagit serve <项目目录>',
      'warning',
    );
  }
}
