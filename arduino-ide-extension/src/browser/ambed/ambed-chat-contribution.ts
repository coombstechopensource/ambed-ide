import { AbstractViewContribution, codicon } from '@theia/core/lib/browser';
import { QuickInputService } from '@theia/core/lib/browser/quick-input/quick-input-service';
import {
  TabBarToolbarContribution,
  TabBarToolbarRegistry,
} from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { Command, CommandRegistry } from '@theia/core/lib/common/command';
import { KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { MenuModelRegistry } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { nls } from '@theia/core/lib/common/nls';
import { inject, injectable } from '@theia/core/shared/inversify';
import { EDITOR_CONTEXT_MENU } from '@theia/editor/lib/browser/editor-menu';
import * as monaco from '@theia/monaco-editor-core';
import { ArduinoMenus } from '../menu/arduino-menus';
import { ArduinoToolbar } from '../toolbar/arduino-toolbar';
import { AmbedAttachment, AmbedChatWidget } from './ambed-chat-widget';
import { AmbedService, extractCode } from './ambed-service';

export namespace AmbedChatCommands {
  export const TOGGLE: Command = {
    id: 'ambed.chat.toggle',
    label: nls.localize('ambed/chat/toggle', 'Toggle Ambed Chat'),
    category: 'Ambed',
  };
  export const OPEN: Command = {
    id: 'ambed.chat.open',
    label: nls.localize('ambed/chat/open', 'Ask Ambed'),
    category: 'Ambed',
  };
  export const OPEN_TOOLBAR: Command = { id: 'ambed.chat.open-toolbar' };
  export const NEW: Command = {
    id: 'ambed.chat.new',
    label: nls.localize('ambed/chat/new', 'New Chat'),
    category: 'Ambed',
    iconClass: codicon('add'),
  };
  export const EDIT: Command = {
    id: 'ambed.edit',
    label: nls.localize('ambed/edit', 'Edit with Ambed'),
    category: 'Ambed',
  };
  export const EXPLAIN: Command = {
    id: 'ambed.explain',
    label: nls.localize('ambed/explain', 'Explain with Ambed'),
    category: 'Ambed',
  };
  export const FIX: Command = {
    id: 'ambed.fix',
    label: nls.localize('ambed/fix', 'Fix Problems with Ambed'),
    category: 'Ambed',
  };
}

const EDITOR_CONTEXT_AMBED = [...EDITOR_CONTEXT_MENU, '0_ambed'];

@injectable()
export class AmbedChatContribution
  extends AbstractViewContribution<AmbedChatWidget>
  implements TabBarToolbarContribution
{
  @inject(AmbedService)
  private readonly ambedService: AmbedService;
  @inject(QuickInputService)
  private readonly quickInputService: QuickInputService;
  @inject(MessageService)
  private readonly messageService: MessageService;

  constructor() {
    super({
      widgetId: AmbedChatWidget.ID,
      widgetName: AmbedChatWidget.LABEL,
      defaultWidgetOptions: { area: 'right', rank: 100 },
    });
  }

  override registerCommands(registry: CommandRegistry): void {
    registry.registerCommand(AmbedChatCommands.TOGGLE, {
      execute: async () => {
        if (this.tryGetWidget()?.isVisible) {
          this.tryGetWidget()?.close();
        } else {
          await this.openChat();
        }
      },
    });
    registry.registerCommand(AmbedChatCommands.OPEN, {
      execute: () => this.openChat(),
    });
    registry.registerCommand(AmbedChatCommands.OPEN_TOOLBAR, {
      isVisible: (widget) =>
        ArduinoToolbar.is(widget) && widget.side === 'right',
      execute: () => this.openChat(),
    });
    registry.registerCommand(AmbedChatCommands.NEW, {
      isVisible: (widget) =>
        widget === undefined || widget instanceof AmbedChatWidget,
      execute: async () => (await this.openView({ activate: true })).clear(),
    });
    registry.registerCommand(AmbedChatCommands.EDIT, {
      isEnabled: () => !!this.ambedService.currentEditor(),
      execute: () => this.edit(),
    });
    registry.registerCommand(AmbedChatCommands.EXPLAIN, {
      isEnabled: () => !!this.selection(),
      execute: () =>
        this.askChat(
          nls.localize(
            'ambed/explainPrompt',
            'Explain what this code does, step by step.'
          ),
          this.selection()
        ),
    });
    registry.registerCommand(AmbedChatCommands.FIX, {
      isEnabled: () => !!this.ambedService.currentEditor(),
      execute: () => this.fix(),
    });
  }

  override registerKeybindings(registry: KeybindingRegistry): void {
    registry.registerKeybinding({
      command: AmbedChatCommands.OPEN.id,
      keybinding: 'ctrlcmd+l',
    });
    registry.registerKeybinding({
      command: AmbedChatCommands.EDIT.id,
      keybinding: 'ctrlcmd+i',
      when: 'editorTextFocus',
    });
  }

  override registerMenus(registry: MenuModelRegistry): void {
    registry.registerMenuAction(ArduinoMenus.TOOLS__MAIN_GROUP, {
      commandId: AmbedChatCommands.OPEN.id,
      label: AmbedChatWidget.LABEL,
      order: '6',
    });
    registry.registerMenuAction(ArduinoMenus.TOOLS__MAIN_GROUP, {
      commandId: AmbedChatCommands.EDIT.id,
      label: AmbedChatCommands.EDIT.label,
      order: '7',
    });
    registry.registerMenuAction(ArduinoMenus.TOOLS__MAIN_GROUP, {
      commandId: AmbedChatCommands.FIX.id,
      label: AmbedChatCommands.FIX.label,
      order: '8',
    });
    [
      AmbedChatCommands.OPEN,
      AmbedChatCommands.EDIT,
      AmbedChatCommands.EXPLAIN,
      AmbedChatCommands.FIX,
    ].forEach((command, index) =>
      registry.registerMenuAction(EDITOR_CONTEXT_AMBED, {
        commandId: command.id,
        label: command.label,
        order: String(index),
      })
    );
  }

  registerToolbarItems(registry: TabBarToolbarRegistry): void {
    registry.registerItem({
      id: AmbedChatCommands.NEW.id,
      command: AmbedChatCommands.NEW.id,
      tooltip: AmbedChatCommands.NEW.label,
    });
    registry.registerItem({
      id: 'ambed-chat-toggle',
      command: AmbedChatCommands.OPEN_TOOLBAR.id,
      tooltip: AmbedChatWidget.LABEL,
    });
  }

  private selection(): AmbedAttachment | undefined {
    const editor = this.ambedService.currentEditor();
    const control = editor?.getControl();
    const model = control?.getModel();
    const selection = control?.getSelection();
    if (!editor || !model || !selection || selection.isEmpty()) {
      return undefined;
    }
    const endLine =
      selection.endColumn === 1 &&
      selection.endLineNumber > selection.startLineNumber
        ? selection.endLineNumber - 1
        : selection.endLineNumber;
    return {
      file: this.ambedService.relativePath(editor.uri.toString()),
      startLine: selection.startLineNumber,
      endLine,
      code: model.getValueInRange(selection),
    };
  }

  private async openChat(): Promise<AmbedChatWidget> {
    const attachment = this.selection();
    const widget = await this.openView({ activate: true, reveal: true });
    if (attachment) {
      widget.attach(attachment);
    }
    widget.focusInput();
    return widget;
  }

  private async askChat(
    question: string,
    attachment?: AmbedAttachment
  ): Promise<void> {
    const widget = await this.openView({ activate: true, reveal: true });
    if (widget.busy) {
      this.messageService.info(
        nls.localize('ambed/chat/busy', 'Ambed is still answering.')
      );
      return;
    }
    await widget.send(question, attachment);
  }

  private async fix(): Promise<void> {
    const editor = this.ambedService.currentEditor();
    const model = editor?.getControl().getModel();
    if (!editor || !model) {
      return;
    }
    const problems = monaco.editor
      .getModelMarkers({ resource: model.uri })
      .filter((marker) => marker.severity >= monaco.MarkerSeverity.Warning)
      .map(
        (marker) =>
          `- Line ${marker.startLineNumber}: ${marker.message.split('\n')[0]}`
      );
    await this.askChat(
      problems.length
        ? `Fix these problems in ${this.ambedService.relativePath(
            editor.uri.toString()
          )}:\n${problems.join('\n')}`
        : `Find and fix bugs in ${this.ambedService.relativePath(
            editor.uri.toString()
          )}.`,
      this.selection()
    );
  }

  private async edit(): Promise<void> {
    const editor = this.ambedService.currentEditor();
    const control = editor?.getControl();
    const model = control?.getModel();
    const selection = control?.getSelection();
    if (!editor || !control || !model || !selection) {
      return;
    }
    if (this.ambedService.isReadOnly(editor)) {
      this.messageService.warn(
        nls.localize(
          'ambed/readOnly',
          'This file is read-only, so Ambed cannot change it.'
        )
      );
      return;
    }
    const empty = selection.isEmpty();
    const instruction = await this.quickInputService.input({
      title: AmbedChatCommands.EDIT.label,
      placeHolder: empty
        ? nls.localize(
            'ambed/editor/generate',
            'Describe the code to generate at the cursor'
          )
        : nls.localize(
            'ambed/editor/change',
            'Describe how to change the selected code'
          ),
    });
    if (!instruction?.trim()) {
      return;
    }
    const line = selection.startLineNumber;
    const blank = !model.getLineContent(line).trim();
    const endLine =
      !empty &&
      selection.endColumn === 1 &&
      selection.endLineNumber > selection.startLineNumber
        ? selection.endLineNumber - 1
        : selection.endLineNumber;
    const append = empty && !blank;
    const range = append
      ? new monaco.Range(
          line,
          model.getLineMaxColumn(line),
          line,
          model.getLineMaxColumn(line)
        )
      : new monaco.Range(line, 1, endLine, model.getLineMaxColumn(endLine));
    const file = this.ambedService.relativePath(editor.uri.toString());
    const question = empty
      ? `Write code to insert in ${file} ${
          append ? 'after' : 'at'
        } line ${line}: ${instruction}\nRespond with only the code to insert, in a single fenced code block, fully indented for that position.`
      : `Rewrite the selected code: ${instruction}\nRespond with only the complete replacement for the selected lines, in a single fenced code block, preserving their indentation.`;
    const version = model.getAlternativeVersionId();
    const controller = new AbortController();
    const progress = await this.messageService.showProgress(
      {
        text: nls.localize(
          'ambed/editor/progress',
          'Ambed is editing {0}…',
          file
        ),
        options: { cancelable: true },
      },
      () => controller.abort()
    );
    try {
      const answer = await this.ambedService.ask({
        question,
        selection: empty ? undefined : model.getValueInRange(range),
        signal: controller.signal,
      });
      const code = extractCode(answer) ?? answer.trim();
      if (!code || controller.signal.aborted) {
        return;
      }
      if (model.isDisposed() || model.getAlternativeVersionId() !== version) {
        this.messageService.warn(
          nls.localize(
            'ambed/editor/changed',
            'The file changed while Ambed was working, so the edit was not applied.'
          )
        );
        return;
      }
      control.pushUndoStop();
      control.executeEdits('ambed', [
        { range, text: append ? `\n${code}` : code, forceMoveMarkers: true },
      ]);
      control.pushUndoStop();
      control.focus();
    } catch (err) {
      if (!controller.signal.aborted) {
        this.messageService.error(
          err instanceof Error ? err.message : String(err)
        );
      }
    } finally {
      progress.cancel();
    }
  }
}
