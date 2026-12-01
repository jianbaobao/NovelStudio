'use strict';
// 中文应用菜单：Electron 默认给的是 File/Edit/View/Window/Help。
// 这里全部换成中文，并补上「找得到的入口」——检查更新、数据目录、使用手册。
const { Menu, dialog, shell, app } = require('electron');

function buildTemplate(deps) {
  const openRelease = () => {
    try { shell.openExternal('https://github.com/jianbaobao/NovelStudio/releases/latest'); } catch (e) {}
  };
  return [
    {
      label: '文件',
      submenu: [
        { label: '新建作品', accelerator: 'CmdOrCtrl+N', click: () => deps.openStudio && deps.openStudio() },
        { type: 'separator' },
        { label: '打开数据目录', click: () => deps.openDataDir && deps.openDataDir() },
        { label: '导出项目备份', click: () => deps.backup && deps.backup() },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新界面', role: 'reload' },
        { label: '开发者工具', accelerator: 'F12', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '关闭窗口', role: 'close' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '使用手册', click: () => deps.openManual && deps.openManual() },
        { label: '检查更新', click: () => deps.checkUpdate && deps.checkUpdate() },
        { label: '打开发布页', click: openRelease },
        { type: 'separator' },
        {
          label: '关于墨引',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '关于墨引',
              message: '墨引 · AI 小说工坊',
              detail: '版本 ' + app.getVersion() + '\nAI 写作 + 真人打字模拟 + 自动上架\nhttps://github.com/jianbaobao/NovelStudio',
              buttons: ['好'],
            });
          },
        },
      ],
    },
  ];
}

/** 安装中文菜单；deps 里给的回调没提供也不会崩 */
function installChineseMenu(deps) {
  try {
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildTemplate(deps || {})));
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { installChineseMenu: installChineseMenu, buildTemplate: buildTemplate };
