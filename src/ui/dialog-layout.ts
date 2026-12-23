import type { Modal } from "obsidian";

/** Keep the title in Obsidian's native header, outside the scrolling content. */
export function dialogTitle(modal: Modal, title: string): void {
  modal.contentEl.addClass("sd-dialog");
  modal.setTitle(title);
}

export function dialogActions(root: HTMLElement, extra = ""): HTMLElement {
  return root.createDiv({ cls: ("sd-dialog-actions " + extra).trim() });
}
