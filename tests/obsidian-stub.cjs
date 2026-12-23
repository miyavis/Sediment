/**
 * 测试用 obsidian 桩模块（Pulsewright 思路）：
 * 让导入了 obsidian 的源码模块能在 Node 里被 require，从而对纯函数做单测。
 * 只提供模块加载/纯函数路径上用到的最小表面，UI 类均为无操作占位。
 */
class TFile {
  constructor(path = "") {
    this.path = path;
    this.basename = path.split("/").pop()?.replace(/\.md$/, "") ?? "";
    this.name = path.split("/").pop() ?? "";
    this.parent = null;
    this.stat = { ctime: 0, mtime: 0, size: 0 };
  }
}
class TFolder {
  constructor(path = "") {
    this.path = path;
    this.children = [];
  }
}
class Notice {
  /** 测试可断言的通知消息记录（按出现顺序）。 */
  static messages = [];
  /** 非字符串通知（DocumentFragment：带动作按钮的提示）单独记录，供断言按钮行为。 */
  static fragments = [];
  constructor(message) {
    if (typeof message === "string") {
      this.message = message;
      Notice.messages.push(message);
      return;
    }
    this.message = message;
    Notice.fragments.push(message);
  }
  setMessage(message) { this.message = String(message); return this; }
  hide() {}
}
class Component {
  load() {}
  unload() {}
  register() {}
  registerEvent() {}
  registerInterval() {}
}
class Plugin extends Component {}
class ItemView extends Component {
  constructor(leaf) { super(); this.leaf = leaf; this.contentEl = {}; }
}
/** 已创建的弹窗实例（按构造顺序），供调用点断言构造参数（如 DiffModal 的截断标注）。 */
const createdModals = [];
class Modal extends Component {
  constructor(app) {
    super();
    this.app = app;
    this.contentEl = {};
    // DiffModal 会在 onOpen 里给弹窗容器加类；测试桩保持最少可写表面即可。
    this.containerEl = { addClass() {} };
    createdModals.push(this);
  }
  setTitle(title) { this.title = title; return this; }
  open() {}
  close() {}
}
class PluginSettingTab extends Component {
  constructor(app, plugin) { super(); this.app = app; this.plugin = plugin; this.containerEl = {}; }
  display() {}
  hide() {}
}
class Setting {
  constructor() {}
  setName() { return this; }
  setDesc() { return this; }
  addText() { return this; }
  addToggle() { return this; }
  addDropdown() { return this; }
  addButton() { return this; }
}
class WorkspaceLeaf {}
class WorkspaceSidedock {}
/** 菜单桩：只保留源码用到的最小面（addItem / showAtPosition / showAtMouseEvent）。 */
class Menu {
  constructor() {
    this.items = [];
  }
  addItem(callback) {
    const item = {
      title: "",
      checked: null,
      click: null,
      setTitle(title) { item.title = title; return item; },
      setChecked(checked) { item.checked = checked; return item; },
      onClick(handler) { item.click = handler; return item; },
    };
    this.items.push(item);
    if (callback) callback(item);
    return this;
  }
  showAtPosition() {}
  showAtMouseEvent() {}
}
/** 图标注册桩：记录注册过的 id，供启动用例断言「两个图标都注册了」。 */
const registeredIcons = [];
function addIcon(id) {
  registeredIcons.push(id);
  return id;
}
const MarkdownRenderer = { render: async () => {} };
function normalizePath(path) { return String(path).replace(/([\\/])+/g, "/").replace(/(^\/|\/$)/g, ""); }

/**
 * 极简 DOM 片段桩：只为让源码里的 createFragment() 在 Node 里能建按钮。
 * 不替换任何既有行为；真实 Obsidian 运行时用的是浏览器实现。
 */
function stubFragmentNode(tag) {
  const node = {
    tag,
    text: "",
    classes: new Set(),
    attrs: {},
    children: [],
    onclick: null,
    disabled: false,
    createEl(childTag, info, callback) {
      const child = stubFragmentNode(childTag);
      const o = typeof info === "string" ? { cls: info } : (info ?? {});
      if (o.cls) for (const name of [].concat(o.cls)) child.classes.add(name);
      if (o.text !== undefined) child.text = String(o.text);
      if (o.attr) Object.assign(child.attrs, o.attr);
      node.children.push(child);
      if (callback) callback(child);
      return child;
    },
    createDiv(info, callback) { return node.createEl("div", info, callback); },
    createSpan(info, callback) { return node.createEl("span", info, callback); },
    addClass(...names) { for (const name of names) node.classes.add(name); },
    toggleClass(name, on) { if (on) node.classes.add(name); else node.classes.delete(name); },
    setAttribute(name, value) { node.attrs[name] = value; },
    setText(value) { node.text = value; node.children = []; },
    empty() { node.text = ""; node.children = []; },
    addEventListener() {},
    querySelectorAll(selector) {
      const out = [];
      for (const child of node.children) {
        if (child.tag === selector) out.push(child);
        out.push(...child.querySelectorAll(selector));
      }
      return out;
    },
    hide() {},
    show() {},
  };
  return node;
}
globalThis.createFragment = (callback) => {
  const fragment = stubFragmentNode("#fragment");
  if (callback) callback(fragment);
  return fragment;
};
const moment = () => ({ format: () => "" });
moment.locale = () => "zh";
const Platform = { isMobile: false, isDesktop: true };

async function requestUrl() {
  throw new Error("requestUrl 未在测试桩中实现：请注入假请求函数");
}

module.exports = {
  TFile,
  TFolder,
  Notice,
  Component,
  Plugin,
  ItemView,
  Modal,
  PluginSettingTab,
  Setting,
  WorkspaceLeaf,
  WorkspaceSidedock,
  MarkdownRenderer,
  Menu,
  addIcon,
  /** 已注册的图标 id（按注册顺序），供启动用例断言。 */
  registeredIcons,
  /** 已构造的弹窗实例，供调用点断言构造参数。 */
  createdModals,
  normalizePath,
  moment,
  Platform,
  requestUrl,
};